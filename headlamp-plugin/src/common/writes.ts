import { ApiProxy } from '@kinvolk/headlamp-plugin/lib';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import { dequal as equal } from 'dequal/lite';
import { clusterSetLabel } from '../map/resources';
import type { ManagedCluster } from '../resources';

export interface HubRequest {
  hub: string;
  path: string;
  method: 'PATCH' | 'POST' | 'PUT' | 'DELETE';
  body: unknown;
  original?: Record<string, any>;
  target?: { kind: string; name: string; namespace?: string; uid?: string };
}
export async function sendHubRequest(
  { hub, path, method, body }: HubRequest,
  mode: 'dryRun' | 'save'
) {
  if (!hub) throw new Error('Missing hub connection');
  // For DELETE the API server decodes a nonempty DeleteOptions body instead of query parameters.
  const payload =
    mode === 'dryRun' && method === 'DELETE' ? { ...(body as object), dryRun: ['All'] } : body;
  const query = new URLSearchParams();
  if (mode === 'dryRun') query.set('dryRun', 'All');
  if (method !== 'DELETE') query.set('fieldValidation', 'Strict');
  const params = query.toString();
  const url = params ? path + '?' + params : path;
  return ApiProxy.clusterRequest(url, {
    cluster: hub,
    method,
    autoLogoutOnAuthError: false,
    headers: {
      'Content-Type': method === 'PATCH' ? 'application/json-patch+json' : 'application/json',
    },
    body: JSON.stringify(payload),
  });
}

export function readResource(hub: string, path: string) {
  if (!hub) throw new Error('Missing hub connection');
  return ApiProxy.clusterRequest(path, { cluster: hub, autoLogoutOnAuthError: false });
}

function collectionPath(apiVersion: string, apiName: string, namespace?: string) {
  const scope = namespace ? '/namespaces/' + encodeURIComponent(namespace) : '';
  return `/apis/${apiVersion}${scope}/${apiName}`;
}

function resourcePath(item: KubeObject) {
  const { apiName, apiVersion, isNamespaced } = item._class();
  const { namespace, name } = item.metadata;
  if (!name || (isNamespaced && !namespace)) throw new Error('Missing resource coordinates');
  const version = Array.isArray(apiVersion) ? apiVersion[0] : apiVersion;
  return (
    collectionPath(version, apiName, isNamespaced ? namespace : undefined) +
    '/' +
    encodeURIComponent(name)
  );
}

export function createRequest(
  {
    apiName,
    apiVersion,
    kind,
    isNamespaced,
  }: { apiName: string; apiVersion: string; kind: string; isNamespaced?: boolean },
  hub: string,
  namespace: string,
  name: string,
  spec: unknown
): HubRequest {
  if (
    !name ||
    (isNamespaced === false
      ? !!namespace
      : !/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(namespace) || namespace.length > 63)
  )
    throw new Error('Invalid resource coordinates');
  return {
    hub,
    path: collectionPath(apiVersion, apiName, namespace),
    method: 'POST',
    body: {
      apiVersion,
      kind,
      metadata: { name, namespace: namespace || undefined },
      ...(kind === 'PlacementBinding' ? bindingFields(spec as Record<string, unknown>) : { spec }),
    },
    target: { kind, namespace, name },
  };
}

const metadataOf = (item: KubeObject) => item.jsonData.metadata ?? item.metadata;

/** Changes when the object is replaced or comes from another connection, to reset dialog state. */
export const identityKey = (item: KubeObject) =>
  JSON.stringify([item.cluster, metadataOf(item).uid]);

function preconditions(item: KubeObject) {
  const { uid, resourceVersion, deletionTimestamp } = metadataOf(item);
  if (!uid || !resourceVersion || deletionTimestamp)
    throw new Error('Missing or stale resource identity');
  return { uid, resourceVersion };
}

function objectRef(item: KubeObject) {
  const { name, namespace, uid } = metadataOf(item);
  return { kind: item.kind, name, namespace, uid };
}
export function deleteRequest(item: KubeObject): HubRequest {
  return {
    hub: item.cluster,
    path: resourcePath(item),
    method: 'DELETE',
    body: {
      apiVersion: 'v1',
      kind: 'DeleteOptions',
      preconditions: preconditions(item),
    },
    target: objectRef(item),
  };
}

/** The object on the hub, if it is still the one that was reviewed and is not being deleted. */
async function readLive(item: KubeObject) {
  const current = await readResource(item.cluster, resourcePath(item));
  const { uid } = metadataOf(item);
  return !!uid && uid === current.metadata.uid && !current.metadata.deletionTimestamp
    ? current
    : undefined;
}

export async function isLiveObject(item: KubeObject) {
  return !!(await readLive(item));
}

export async function matchesReviewedSpec(item: KubeObject) {
  const current = await readLive(item);
  return !!current && equal(current.spec, item.jsonData.spec);
}

/** Set one label or annotation, adding the whole map when the object has none. */
export function metadataRequest(
  item: KubeObject,
  field: 'labels' | 'annotations',
  key: string,
  value: string
) {
  // JSON Pointer escaping: "~" first, then "/".
  const token = key.replace(/~/g, '~0').replace(/\//g, '~1');
  return fieldsRequest(item, [
    item.metadata[field]
      ? { op: 'add', path: `/metadata/${field}/${token}`, value }
      : { op: 'add', path: `/metadata/${field}`, value: { [key]: value } },
  ]);
}

export function moveClusterRequest(item: ManagedCluster, setName: string) {
  return metadataRequest(item, 'labels', clusterSetLabel, setName);
}

/** Apply only the reviewed change, and fail if the object was replaced or changed. */
export function patchRequest(
  item: KubeObject,
  path: '/spec' | '/spec/hubAcceptsClient' | '/spec/remediationAction',
  value: unknown
) {
  return fieldsRequest(item, [{ op: 'add', path, value }]);
}

export const bindingKeys = ['placementRef', 'subjects', 'bindingOverrides', 'subFilter'] as const;
export function bindingFields(data: Record<string, unknown>) {
  return Object.fromEntries(
    bindingKeys.filter(key => data[key] !== undefined).map(key => [key, data[key]])
  );
}

export function fieldsRequest(
  item: KubeObject,
  changes: {
    path:
      | '/spec'
      | '/spec/hubAcceptsClient'
      | '/spec/remediationAction'
      | '/spec/taints'
      | `/metadata/${'labels' | 'annotations'}${string}`
      | `/${(typeof bindingKeys)[number]}`;
    op: 'add' | 'remove';
    value?: unknown;
  }[]
): HubRequest {
  const { uid, resourceVersion } = preconditions(item);
  return {
    hub: item.cluster,
    path: resourcePath(item),
    method: 'PATCH',
    body: [
      { op: 'test', path: '/metadata/uid', value: uid },
      { op: 'test', path: '/metadata/resourceVersion', value: resourceVersion },
      ...changes,
    ],
    target: objectRef(item),
    original: item.jsonData,
  };
}
