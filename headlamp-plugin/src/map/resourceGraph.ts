import { namespaceAllowed } from '../common/namespaces';
import { ownershipCollections } from './dependents';
import { baseCollections, Collection, collectionKey, ResourceCatalog } from './discovery';
import { nativeClass } from './nativeClass';
import { ResourceReference } from './references';
import {
  ClusterConnection,
  clusterGroup,
  isInventoryResource,
  MapResource,
  ResourceType,
} from './resources';
import type { CollectionState } from './watch';

export type FleetLayer = 'overview' | 'fleet' | 'related';

export interface MapNode {
  id: string;
  label: string;
  subtitle: string;
  item?: MapResource;
  /** Connection shown on synthetic nodes with no Kubernetes object. */
  connection?: string;
  scope?: { cluster: string; namespace: string };
  hasCustomResourceRoute?: boolean;
  status?: 'warning' | 'error' | 'success';
  connections?: { name: string; provider: string }[];
  facts: Set<string>;
  workSummary?: { total?: number; failed?: number };
  overviewAction?: 'cluster' | 'work' | 'children';
  neighbors?: { id: string; relation: string; incoming: boolean }[];
}
export interface Topology {
  nodes: MapNode[];
  edges: { id: string; source: string; target: string; label: string }[];
}
export interface ObservedCollection extends CollectionState {
  request: Collection;
}

export function connectionNodeId(cluster: string, uid: string) {
  return JSON.stringify(['ocm-object', cluster, uid]);
}

export function createResourceGraph(
  catalogs: Map<string, ResourceCatalog>,
  collections: Map<string, ObservedCollection>,
  connections: ClusterConnection[],
  layer: FleetLayer
) {
  const allInventory = layer !== 'overview';
  const expanded = layer === 'related';
  const requests = new Map<string, Collection>();
  const nodes = new Map<string, MapNode>();
  const edges = new Map<string, Topology['edges'][number]>();
  const byAddress = new Map<string, MapResource>();
  const byKind = new Map<string, MapResource[]>();
  const queue: MapResource[] = [];
  const crds = new Set<string>();
  const ids = new Map<MapResource, string>();
  // Scope shared endpoints before either list arrives so a late list or a failed
  // watch cannot change the ID of an open node on the other connection.
  const servers = new Set<string>();
  const sharedServers = new Set<string>();
  for (const { selected, server } of connections) {
    if (!selected || !server) continue;
    if (servers.has(server)) sharedServers.add(server);
    servers.add(server);
  }
  // Different URLs can also serve the same UID. Index all watched objects before
  // individual layers decide which nodes to include.
  const uidOwners = new Map<string, string | null>();
  const connectionsByName = new Map(connections.map(c => [c.name, c]));
  const types = new Map<string, ResourceType>();
  const typeKey = (cluster: string, group: string, kindOrResource: string) =>
    [cluster, group, kindOrResource].join('/');
  const address = (cluster: string, group: string, kind: string, ns: string, name: string) =>
    [cluster, group, kind, ns || '', name].join('/');
  for (const [cluster, catalog] of catalogs) {
    for (const type of catalog.types) {
      types.set(typeKey(cluster, type.group, type.kind), type);
      types.set(typeKey(cluster, type.group, type.resource), type);
    }
    if (allInventory)
      for (const request of baseCollections(
        cluster,
        catalog,
        connectionsByName.get(cluster)?.namespaces ?? []
      ))
        requestCollection(request);
    if (expanded)
      for (const request of ownershipCollections(
        cluster,
        catalog,
        connectionsByName.get(cluster)?.namespaces ?? []
      ))
        requestCollection(request);
    for (const error of catalog.errors) notice(cluster, 'API discovery', error);
  }
  // The named watch is also used to validate owner changes between metadata polls.
  const observed = [...collections.values()].sort(
    (a, b) => Number(!!b.request.name) - Number(!!a.request.name)
  );
  const reconnecting = new WeakMap<MapResource['object'], string>();
  for (const { request, items, error, reconnecting: retry } of observed) {
    const { cluster, type } = request;
    const connection = connectionsByName.get(cluster);
    if (types.get(typeKey(cluster, type.group, type.resource))?.apiVersion !== type.apiVersion)
      continue;
    if (type.namespaced && connection?.noNamespaces) continue;
    if (
      request.type.group === 'apiextensions.k8s.io' &&
      request.type.kind === 'CustomResourceDefinition'
    )
      for (const crd of items) crds.add(request.cluster + '/' + crd.metadata.name);
    if (request.metadataOnly) {
      if (expanded && error)
        notice(request.cluster, 'Related resource access', request.type.kind + ' · ' + error);
      continue;
    }
    if (error && requests.has(collectionKey(request)))
      notice(
        request.cluster,
        request.type.kind + (request.namespace ? ' in ' + request.namespace : ''),
        error,
        request.type.apiVersion
      );
    const onHub = types.has(typeKey(cluster, clusterGroup, 'ManagedCluster'));
    for (const object of items) {
      if (type.namespaced && !inScope(cluster, object.metadata.namespace)) continue;
      const key = address(
        cluster,
        type.group,
        type.kind,
        object.metadata.namespace,
        object.metadata.name
      );
      if (byAddress.has(key)) continue;
      const uid = object.metadata.uid;
      const owner = uidOwners.get(uid);
      if (owner === undefined) uidOwners.set(uid, cluster);
      else if (owner !== cluster) uidOwners.set(uid, null);
      const item = { cluster, type, object, onHub };
      byAddress.set(key, item);
      if (retry) reconnecting.set(object, retry);
      const index = typeKey(cluster, type.group, type.kind);
      if (!byKind.has(index)) byKind.set(index, []);
      byKind.get(index).push(item);
    }
  }
  const resourcesOfKind = (c: string, g: string, k: string) => byKind.get(typeKey(c, g, k)) ?? [];
  const findResource = (c: string, g: string, k: string, ns: string, n: string) =>
    byAddress.get(address(c, g, k, ns, n));
  /** Whether the namespace filter and the connection's allowed namespaces permit this one. */
  function inScope(cluster: string, namespace: string) {
    const connection = connectionsByName.get(cluster);
    return !connection?.noNamespaces && namespaceAllowed(connection?.namespaces ?? [], namespace);
  }
  function requestCollection(c: Collection) {
    if (c.type.namespaced && !inScope(c.cluster, c.namespace)) return;
    requests.set(collectionKey(c), c);
    return collections.get(collectionKey(c));
  }
  function notice(cluster: string, label: string, fact: string, version?: string) {
    const id = JSON.stringify(['ocm-notice', cluster, label, version]);
    if (!nodes.has(id))
      nodes.set(id, {
        id,
        label,
        connection: cluster,
        subtitle: version || '',
        status: 'warning',
        facts: new Set(),
      });
    nodes.get(id).facts.add(fact);
  }
  function includeResource(item: MapResource): MapNode {
    if (!ids.has(item)) {
      // Retain the standard Headlamp node ID wherever it identifies a single connection.
      const uid = item.object.metadata.uid;
      const shared =
        sharedServers.has(connectionsByName.get(item.cluster)?.server) ||
        uidOwners.get(uid) === null;
      const id = shared ? connectionNodeId(item.cluster, uid) : uid;
      ids.set(item, id);
      const crd = types.get(
        typeKey(item.cluster, 'apiextensions.k8s.io', 'CustomResourceDefinition')
      );
      if (
        !expanded &&
        crd &&
        item.type.group &&
        !isInventoryResource(item.type) &&
        !nativeClass(item)
      ) {
        requestCollection({
          cluster: item.cluster,
          type: crd,
          name: item.type.resource + '.' + item.type.group,
          metadataOnly: true,
        });
      }
      if (!nodes.has(id))
        nodes.set(id, {
          id,
          label: item.object.metadata.name,
          subtitle: item.type.kind,
          item,
          hasCustomResourceRoute:
            crds.has(item.cluster + '/' + item.type.resource + '.' + item.type.group) ||
            (isInventoryResource(item.type) &&
              item.type.group !== 'proxy.open-cluster-management.io'),
          facts: new Set(),
        });
      queue.push(item);
    }
    const node = nodes.get(ids.get(item));
    for (const message of catalogs.get(item.cluster)?.reconnecting ?? [])
      node.facts.add('Reconnecting · API discovery · ' + message);
    if (reconnecting.has(item.object))
      node.facts.add('Reconnecting · ' + reconnecting.get(item.object));
    return node;
  }
  function connect(from: MapNode, to: MapNode, label: string) {
    if (from.id === to.id) return;
    const id =
      label === 'Owns' ? from.id + '-' + to.id : JSON.stringify(['ocm', from.id, to.id, label]);
    if (edges.has(id)) return edges.get(id);
    const edge = { id, source: from.id, target: to.id, label };
    edges.set(id, edge);
    function neighbor(node: MapNode, other: MapNode, incoming: boolean) {
      (node.neighbors ??= []).push({ id: other.id, relation: label, incoming });
    }
    neighbor(from, to, false);
    neighbor(to, from, true);
    return edge;
  }
  function resolveReference(
    source: MapNode,
    cluster: string,
    ref: ResourceReference,
    matchesTarget?: (item: MapResource) => boolean
  ) {
    const type = types.get(typeKey(cluster, ref.group || '', ref.kind || ref.resource));
    const title = [
      ref.kind || ref.resource,
      [ref.namespace, ref.name].filter(Boolean).join('/'),
    ].join(' ');
    if (!type) {
      source.facts.add(ref.relation + ' · ' + title + ' · API unavailable on ' + cluster);
      return;
    }
    const ns = type.namespaced ? ref.namespace : undefined;
    if (type.namespaced && !ns) {
      source.facts.add(ref.relation + ' · ' + title + ' · namespace unknown');
      return;
    }
    if (ns && !inScope(cluster, ns)) {
      source.facts.add(ref.relation + ' · ' + title + ' · outside configured namespaces');
      return;
    }
    const base = isInventoryResource(type);
    if (allInventory && !base && !expanded) {
      source.facts.add(ref.relation + ' · ' + title + ' · expand Related resources');
      return;
    }
    const allowed = connectionsByName.get(cluster)?.namespaces ?? [];
    let state = requestCollection({
      cluster,
      type,
      namespace: allInventory && base && !allowed.length ? undefined : ns,
      name: allInventory && base ? undefined : ref.name,
    });
    if (base && state?.error?.startsWith('403') && ref.name)
      state = requestCollection({ cluster, type, namespace: ns, name: ref.name });
    const found = findResource(cluster, type.group, type.kind, ns, ref.name);
    const removed =
      state?.request.name &&
      state?.loaded &&
      !state.items.some(o => o.metadata.uid === found?.object.metadata.uid);
    if (!state?.error && !removed && found && (!ref.uid || ref.uid === found.object.metadata.uid)) {
      if (matchesTarget && !matchesTarget(found)) return;
      return includeResource(found);
    } else {
      const reason =
        state?.error ||
        (found && !removed ? 'UID changed' : state?.loaded ? 'not found' : 'loading');
      source.facts.add(ref.relation + ' · ' + title + ' · ' + reason);
    }
  }
  function connectReference(
    source: MapNode,
    cluster: string,
    ref: ResourceReference,
    matchesTarget?: (item: MapResource) => boolean
  ) {
    const target = resolveReference(source, cluster, ref, matchesTarget);
    if (!target) return;
    if (ref.incoming) connect(target, source, ref.relation);
    else connect(source, target, ref.relation);
  }
  if (allInventory)
    for (const item of byAddress.values())
      if (isInventoryResource(item.type)) includeResource(item);

  const findType = (cluster: string, group: string, kind: string) =>
    types.get(typeKey(cluster, group, kind));
  return {
    nodes,
    edges,
    requests,
    queue,
    resourcesOfKind,
    findResource,
    requestCollection,
    includeResource,
    connect,
    connectReference,
    resolveReference,
    findType,
    connectionsByName,
    notice,
  };
}
export type ResourceGraph = ReturnType<typeof createResourceGraph>;
