import { serverHash } from '../managed/serverHash';
import { Collection, discoverResources, ResourceCatalog } from './discovery';
import { MetadataScanner } from './metadataScanner';
import { buildFleetOverview, FleetFocus } from './overview';
import { connectionNodeId, FleetLayer } from './resourceGraph';
import { ClusterConnection, ResourceObject, statusOf } from './resources';
import { buildTopology, MapNode, ObservedCollection, Topology } from './topology';
import { CollectionState, watchCollection } from './watch';

/** Metadata scan progress of one connection. */
export interface ScanProgress {
  complete: number;
  total: number;
  failed: number;
  last?: number;
  active: number;
}
export interface FleetDetails {
  /** JSON of [connection, ScanProgress] pairs; a string so that subscribers can compare it. */
  scanStatus: () => string;
  node: (id: string) => MapNode | undefined;
  resourceNode: (cluster: string, uid: string) => MapNode | undefined;
  subscribe: (update: () => void) => () => void;
}
export type { FleetLayer } from './resourceGraph';
type Listener = (graph: Topology, details: FleetDetails) => void;

/** Map sources share discovery and collection watches for the same cluster selection. */
export function subscribeFleet(
  connections: ClusterConnection[],
  layer: FleetLayer,
  listener: Listener
) {
  const key = JSON.stringify(connections);
  let inventory = activeMaps.get(key);
  if (!inventory) {
    inventory = new FleetInventory(connections.map(c => ({ ...c })));
    activeMaps.set(key, inventory);
  }
  const subscription = inventory.subscribe(layer, listener);
  const release = () => {
    subscription.close();
    if (!inventory.hasSubscribers) {
      inventory.close();
      activeMaps.delete(key);
      for (const update of mapChangeListeners) update();
    }
  };
  return Object.assign(release, { setFocus: subscription.setFocus });
}
const activeMaps = new Map<string, FleetInventory>();
const reverseOwnerScanner = new MetadataScanner();

/** A metadata list without a name, which the reverse-owner scanner reads in turn. */
function isSweep(c: Collection) {
  return !!c.metadataOnly && !c.name;
}

const mapChangeListeners = new Set<() => void>();
export function subscribeToMapChanges(update: () => void) {
  mapChangeListeners.add(update);
  return () => {
    mapChangeListeners.delete(update);
  };
}

/** Look up an existing Map subscription without starting a new fleet scan from a detail page. */
export function activeResourceDetails(cluster: string, uid: string) {
  for (const inventory of activeMaps.values()) {
    const details = inventory.details;
    if (details.resourceNode(cluster, uid)) return details;
  }
}

class FleetInventory {
  private readonly subscribers = new Map<
    Listener,
    { layer: FleetLayer; focus: FleetFocus; signature?: string }
  >();
  private readonly catalogs = new Map<string, ResourceCatalog>();
  private readonly collections = new Map<string, ObservedCollection>();
  private readonly stops = new Map<string, () => void>();
  private readonly abort = new AbortController();
  private latestNodes = new Map<string, MapNode>();
  private readonly detailListeners = new Set<() => void>();
  private readonly scanning = new Set<string>();
  private readonly lastRead = new Map<string, number>();
  readonly details: FleetDetails = {
    scanStatus: () => {
      const progress = new Map<string, ScanProgress>();
      for (const [key, state] of this.collections) {
        if (!isSweep(state.request)) continue;
        const { cluster } = state.request;
        const entry = progress.get(cluster) ?? {
          complete: 0,
          active: 0,
          total: 0,
          failed: 0,
          last: this.lastRead.get(cluster),
        };
        entry.total++;
        if (this.scanning.has(key)) entry.active++;
        if (state.error || state.reconnecting) entry.failed++;
        else if (state.loaded) entry.complete++;
        progress.set(cluster, entry);
      }
      return JSON.stringify([...progress]);
    },
    node: id => this.latestNodes.get(id),
    resourceNode: (cluster, uid) => {
      const node =
        this.latestNodes.get(uid) ?? this.latestNodes.get(connectionNodeId(cluster, uid));
      return node?.item?.cluster === cluster ? node : undefined;
    },
    subscribe: update => {
      this.detailListeners.add(update);
      return () => this.detailListeners.delete(update);
    },
  };
  private timer?: ReturnType<typeof setTimeout>;
  private refreshTimer?: ReturnType<typeof setTimeout>;

  constructor(private connections: ClusterConnection[]) {
    void this.discover();
  }

  private async discover() {
    await Promise.all(
      this.connections
        .filter(c => c.selected)
        .map(async c => {
          const catalog = await discoverResources(
            c.name,
            this.abort.signal,
            this.catalogs.get(c.name)
          );
          if (this.abort.signal.aborted) return;
          const previous = this.catalogs.get(c.name);
          const previousHash = c.hubHash;
          this.catalogs.set(c.name, catalog);
          if (c.server && !c.hubHash && globalThis.crypto?.subtle) {
            c.hubHash = await serverHash(c.server);
          }
          if (previousHash !== c.hubHash || JSON.stringify(previous) !== JSON.stringify(catalog))
            this.changed();
        })
    );
    if (!this.abort.signal.aborted)
      this.refreshTimer = setTimeout(() => void this.discover(), 60000);
  }

  get hasSubscribers() {
    return this.subscribers.size > 0;
  }

  subscribe(layer: FleetLayer, update: Listener) {
    const subscription = { layer, focus: {} };
    this.subscribers.set(update, subscription);
    this.changed();
    return {
      setFocus: (focus: FleetFocus) => {
        subscription.focus = focus;
        this.changed();
      },
      close: () => {
        this.subscribers.delete(update);
        this.changed();
      },
    };
  }

  private changed() {
    if (this.abort.signal.aborted || this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.rebuild();
    }, 40);
  }

  private rebuild() {
    const inputs = [this.catalogs, this.collections, this.connections] as const;
    const layers = new Set([...this.subscribers.values()].map(s => s.layer));
    const fleet = layers.has('fleet') ? buildTopology(...inputs, false) : undefined;
    const related = layers.has('related') ? buildTopology(...inputs, true) : undefined;
    const requests = new Map((related || fleet)?.requests);
    const graphs = new Map<Listener, Topology>();
    for (const [listener, subscription] of this.subscribers) {
      if (subscription.layer === 'overview') {
        const overview = buildFleetOverview(...inputs, subscription.focus);
        for (const [key, request] of overview.requests) requests.set(key, request);
        graphs.set(listener, overview);
      } else graphs.set(listener, subscription.layer === 'fleet' ? fleet : related);
    }
    for (const [key, stop] of this.stops) {
      if (requests.has(key)) continue;
      this.stops.delete(key);
      this.collections.delete(key);
      stop();
    }
    for (const [key, request] of requests) {
      if (this.stops.has(key)) continue;
      this.collections.set(key, { request, items: [], loaded: false });
      const stop = watchCollection(
        request,
        state => {
          const previous = this.collections.get(key);
          this.collections.set(key, { request, ...state });
          const scanned = isSweep(request) && state.loaded && !state.reconnecting && !state.error;
          if (scanned) this.lastRead.set(request.cluster, Date.now());
          if (!this.updateDetailsOnly(previous, state)) this.changed();
          else if (scanned) for (const update of this.detailListeners) update();
        },
        isSweep(request) ? reverseOwnerScanner : undefined,
        active => {
          if (active) this.scanning.add(key);
          else this.scanning.delete(key);
          if (!this.abort.signal.aborted) for (const update of this.detailListeners) update();
        }
      );
      this.stops.set(key, stop);
    }
    this.latestNodes = new Map((related || fleet)?.nodes.map(n => [n.id, n]));
    for (const [listener, graph] of graphs) {
      if (this.subscribers.get(listener).layer !== 'overview') continue;
      for (const node of graph.nodes) {
        const full = this.latestNodes.get(node.id);
        this.latestNodes.set(
          node.id,
          full
            ? {
                ...full,
                workSummary: node.workSummary ?? full.workSummary,
                overviewAction: node.overviewAction ?? full.overviewAction,
                facts: new Set([...full.facts, ...node.facts]),
                neighbors: [
                  ...new Map(
                    [...(full.neighbors ?? []), ...(node.neighbors ?? [])].map(n => [
                      JSON.stringify([n.id, n.relation, n.incoming]),
                      n,
                    ])
                  ).values(),
                ],
              }
            : node
        );
      }
    }
    for (const update of this.detailListeners) update();
    for (const update of mapChangeListeners) update();
    if (related && fleet) {
      const fleetIds = new Set(fleet.nodes.map(n => n.id));
      fleet.nodes = related.nodes.filter(n => fleetIds.has(n.id));
      related.nodes = related.nodes.filter(n => !fleetIds.has(n.id));
      const fleetEdges = new Set(fleet.edges.map(e => e.id));
      related.edges = related.edges.filter(e => !fleetEdges.has(e.id));
    }
    for (const [listener, graph] of graphs) {
      // Arrival order of independent list/watch responses is not a layout change.
      graph.nodes.sort((a, b) => a.id.localeCompare(b.id));
      graph.edges.sort((a, b) => a.id.localeCompare(b.id));
      const signature = JSON.stringify([
        graph.nodes.map(n => [
          n.id,
          n.label,
          n.subtitle,
          n.status ?? statusOf(n.item),
          n.item?.cluster,
          n.item?.type.apiVersion,
          n.item?.object.metadata.namespace,
          n.item?.object.metadata.labels,
          n.item?.object.metadata.ownerReferences,
          n.item?.object.metadata.annotations,
          n.item?.object.spec,
          // Headlamp computes native badges from readiness, job conditions and CSR issuance.
          n.item?.object.status?.phase,
          n.item?.object.status?.conditions?.map?.(c => [c.type, c.status]),
          !!n.item?.object.status?.certificate,
          n.item?.object.status?.active?.length,
          n.item?.object.status?.lastScheduleTime,
          n.item?.object.status?.lastSuccessfulTime,
          n.hasCustomResourceRoute,
          n.item?.object.status?.readyReplicas,
          n.item?.object.status?.numberReady,
          n.item?.object.status?.currentNumberScheduled,
          n.item?.object.status?.desiredNumberScheduled,
        ]),
        graph.edges,
      ]);
      const subscription = this.subscribers.get(listener);
      if (subscription.signature === signature) continue;
      subscription.signature = signature;
      listener(graph, this.details);
    }
  }

  private updateDetailsOnly(previous: ObservedCollection, next: CollectionState) {
    if (
      !previous ||
      previous.loaded !== next.loaded ||
      previous.error !== next.error ||
      previous.reconnecting !== next.reconnecting ||
      previous.items.length !== next.items.length
    )
      return false;
    const old = new Map(previous.items.map(obj => [obj.metadata.uid, obj]));
    const changed = new Map<ResourceObject, ResourceObject>();
    for (const item of next.items) {
      const before = old.get(item.metadata.uid);
      if (!before) return false;
      if (
        before === item ||
        (item.metadata.resourceVersion &&
          item.metadata.resourceVersion === before.metadata.resourceVersion)
      )
        continue;
      if (topologyInput(before) !== topologyInput(item)) return false;
      changed.set(before, item);
    }
    if (changed.size && !previous.request.metadataOnly) {
      for (const [id, node] of this.latestNodes) {
        const current = changed.get(node.item?.object);
        if (current) this.latestNodes.set(id, { ...node, item: { ...node.item, object: current } });
      }
      for (const update of this.detailListeners) update();
    }
    return true;
  }

  close() {
    this.abort.abort();
    clearTimeout(this.timer);
    clearTimeout(this.refreshTimer);
    for (const stop of this.stops.values()) stop();
    this.collections.clear();
    this.latestNodes.clear();
    for (const update of this.detailListeners) update();
    this.detailListeners.clear();
    this.catalogs.clear();
    this.stops.clear();
  }
}

// These fields can change on every heartbeat. The details drawer reads the current object.
function topologyInput(object: ResourceObject) {
  const metadata = { ...object.metadata, resourceVersion: undefined, managedFields: undefined };
  const status = object.status && { ...object.status };
  if (Array.isArray(status?.conditions))
    status.conditions = status.conditions.map(c => ({
      ...c,
      message: undefined,
      lastHeartbeatTime: undefined,
      lastProbeTime: undefined,
    }));
  return JSON.stringify({ ...object, metadata, status });
}
