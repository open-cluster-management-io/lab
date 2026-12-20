import { ApiProxy } from '@kinvolk/headlamp-plugin/lib';
import { namespaceScopes } from '../common/namespaces';
import { apiGroup, isInventoryResource, isTransientRead, list, ResourceType } from './resources';

const aggregated = ['v2', 'v2beta1']
  .map(
    version => 'application/json;g=apidiscovery.k8s.io;v=' + version + ';as=APIGroupDiscoveryList'
  )
  .concat('application/json')
  .join(',');
const legacyRefreshPeriod = 5 * 60 * 1000;
const waitingForDiscovery = new Set<() => void>();
let activeDiscoveryReads = 0;

/** Older API servers need one GET per group/version. Limit this across all selected connections. */
async function readLegacyVersion<T>(signal: AbortSignal, read: () => Promise<T>) {
  if (activeDiscoveryReads < 4) activeDiscoveryReads++;
  else await new Promise<void>(resolve => waitingForDiscovery.add(resolve));
  try {
    signal.throwIfAborted();
    return await read();
  } finally {
    const next = waitingForDiscovery.values().next().value;
    if (next) {
      waitingForDiscovery.delete(next);
      next();
    } else activeDiscoveryReads--;
  }
}

type RootPath = '/api' | '/apis';
type LegacyVersions = Partial<Record<RootPath, { signature: string; readAt: number }>>;

export interface ResourceCatalog {
  types: ResourceType[];
  errors: string[];
  reconnecting?: string[];
  legacyVersions?: LegacyVersions;
}

function describe(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** A group may serve an older version of a resource that its preferred version omits. */
export async function discoverResources(
  cluster: string,
  signal: AbortSignal,
  previous?: ResourceCatalog
): Promise<ResourceCatalog> {
  const request = (path: string, accept = 'application/json') =>
    ApiProxy.clusterRequest(path, {
      cluster,
      signal,
      autoLogoutOnAuthError: false,
      headers: { Accept: accept },
    });
  const types = new Map<string, ResourceType>();
  const errors: string[] = [];
  const reconnecting: string[] = [];
  const legacyVersions: LegacyVersions = {};
  function failed(
    error: { status?: number },
    matches: (t: ResourceType) => boolean,
    message: string
  ) {
    const cached = isTransientRead(error?.status) ? previous?.types.filter(matches) : undefined;
    if (!cached?.length) {
      errors.push(message);
      return;
    }
    reconnecting.push(message);
    for (const type of cached) {
      const key = type.group + '/' + type.resource;
      if (!types.has(key)) types.set(key, type);
    }
  }
  function record(
    version: string,
    kind: string,
    resource: string,
    namespaced: boolean,
    verbs: string[]
  ) {
    const group = apiGroup(version);
    const key = group + '/' + resource;
    if (!resource || resource.includes('/') || !kind || !verbs.includes('list') || types.has(key))
      return;
    types.set(key, {
      group,
      apiVersion: version,
      resource,
      kind,
      namespaced,
      watchable: verbs.includes('watch'),
    });
  }
  async function read(path: RootPath) {
    const data = await request(path, aggregated);
    if (data.kind === 'APIGroupDiscoveryList') {
      for (const group of list(data.items)) {
        for (const version of list(group.versions)) {
          const gv = [group.metadata.name, version.version].filter(Boolean).join('/');
          if (version.freshness === 'Stale') errors.push(gv + ' discovery is stale');
          for (const r of list(version.resources))
            record(gv, r.responseKind?.kind, r.resource, r.scope === 'Namespaced', r.verbs ?? []);
        }
      }
      return;
    }
    // Older Kubernetes versions return APIGroupList/APIVersions.
    const groups = path === '/api' ? [{ versions: [{ groupVersion: 'v1' }] }] : list(data.groups);
    const versionsByGroup = groups.map(group => [
      ...new Set<string>(
        [
          group.preferredVersion?.groupVersion,
          ...list(group.versions).map(v => v.groupVersion),
        ].filter(Boolean)
      ),
    ]);
    const signature = JSON.stringify(versionsByGroup);
    const cached = previous?.legacyVersions?.[path];
    if (cached?.signature === signature && Date.now() - cached.readAt < legacyRefreshPeriod) {
      for (const type of previous.types)
        if ((path === '/api') === !type.group) types.set(type.group + '/' + type.resource, type);
      legacyVersions[path] = cached;
      return;
    }
    let complete = true;
    await Promise.all(
      versionsByGroup.map(async versions => {
        // Prefer the advertised version while retaining kinds only served by older versions.
        for (const version of versions) {
          if (signal.aborted) return;
          try {
            const gv = await readLegacyVersion(signal, () => request(path + '/' + version));
            for (const r of list(gv.resources))
              record(version, r.kind, r.name, r.namespaced, r.verbs ?? []);
          } catch (err) {
            complete = false;
            failed(err, t => t.apiVersion === version, version + ' discovery: ' + describe(err));
          }
        }
      })
    );
    if (complete && !signal.aborted) legacyVersions[path] = { signature, readAt: Date.now() };
  }
  await Promise.all(
    (['/api', '/apis'] as const).map(async path => {
      try {
        await read(path);
      } catch (err) {
        failed(err, t => (path === '/api' ? !t.group : !!t.group), describe(err));
      }
    })
  );
  return { types: [...types.values()], errors, reconnecting, legacyVersions };
}

export interface Collection {
  cluster: string;
  type: ResourceType;
  namespace?: string;
  name?: string;
  labelSelector?: string;
  metadataOnly?: boolean;
}

export function collectionKey(c: Collection) {
  return JSON.stringify([
    c.cluster,
    c.type.apiVersion,
    c.type.resource,
    c.namespace || '',
    c.name || '',
    c.labelSelector || '',
    !!c.metadataOnly,
  ]);
}

export function baseCollections(
  cluster: string,
  catalog: ResourceCatalog,
  namespaces: string[]
): Collection[] {
  return catalog.types.filter(isInventoryResource).flatMap(type =>
    namespaceScopes(type.namespaced ? namespaces : []).map(namespace => ({
      cluster,
      type,
      namespace,
    }))
  );
}

export function collectionPath(c: Collection) {
  const prefix = (c.type.group ? '/apis/' : '/api/') + c.type.apiVersion;
  return (
    prefix +
    (c.namespace ? '/namespaces/' + encodeURIComponent(c.namespace) : '') +
    '/' +
    c.type.resource
  );
}
