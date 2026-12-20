import { scopedList } from '../common/ResourceState';
import {
  decisionGroupIndexLabel,
  decisionGroupNameLabel,
  list,
  placementLabel,
} from '../map/resources';
import { Placement, PlacementDecision } from '../resources';

// A watch can deliver a group's shards separately or move a cluster between shards.
export function reportProblem(
  placement: Pick<Placement, 'metadata' | 'jsonData'>,
  shards: PlacementDecision[]
) {
  if (!shards.length || placement.metadata.deletionTimestamp)
    return 'Waiting for placement decisions';
  const clusters = new Set<string>();
  const names = new Map<string, PlacementDecision>();
  for (const shard of shards) {
    const owner = shard.metadata.ownerReferences?.find(o => o.controller && o.kind === 'Placement');
    if (owner && owner.uid !== placement.metadata.uid)
      return 'UID · ' + shard.metadata.name + ' · ' + owner.uid + ' ≠ ' + placement.metadata.uid;
    if (!shard.decisions || shard.metadata.deletionTimestamp)
      return 'PlacementDecision · ' + shard.metadata.name;
    if (names.has(shard.metadata.name)) return 'PlacementDecision × 2 · ' + shard.metadata.name;
    names.set(shard.metadata.name, shard);
    for (const { clusterName } of shard.decisions) {
      if (!clusterName || clusters.has(clusterName))
        return 'clusterName × 2 · ' + clusterName + ' · ' + shard.metadata.name;
      clusters.add(clusterName);
    }
  }
  const status = placement.jsonData.status;
  if (
    status?.numberOfSelectedClusters !== undefined &&
    clusters.size !== status.numberOfSelectedClusters
  )
    return 'numberOfSelectedClusters · ' + clusters.size + ' ≠ ' + status.numberOfSelectedClusters;
  const groups = list(status?.decisionGroups);
  if (!groups.length) return;
  for (const group of groups) {
    let count = 0;
    for (const name of list<string>(group.decisions)) {
      const shard = names.get(name);
      const labels = shard?.metadata.labels;
      // With neither label, the detail view can use the parent's group by shard name.
      // A partial pair must never turn a named canary into an ordinary indexed group.
      const index = labels?.[decisionGroupIndexLabel];
      const groupName = labels?.[decisionGroupNameLabel];
      if (
        !shard ||
        (group.decisionGroupIndex !== undefined &&
          index !== undefined &&
          index !== String(group.decisionGroupIndex)) ||
        (group.decisionGroupName !== undefined &&
          (index !== undefined || groupName !== undefined) &&
          (groupName ?? '') !== group.decisionGroupName)
      )
        return (shard ? 'decisionGroup · ' : 'PlacementDecision ? · ') + name;
      count += shard.decisions.length;
      names.delete(name);
    }
    if (count !== group.clusterCount)
      return (
        'clusterCount · ' + group.decisionGroupIndex + ' · ' + count + ' ≠ ' + group.clusterCount
      );
  }
  if (names.size) return 'PlacementDecision + ' + [...names.keys()].join(', ');
}
export function completeReport(...args: Parameters<typeof reportProblem>) {
  return !reportProblem(...args);
}

/** Whether the Placement's own status says that it selects no cluster. */
export function reportsNoClusters({
  metadata,
  jsonData,
}: Pick<Placement, 'metadata' | 'jsonData'>) {
  return (
    !metadata.deletionTimestamp &&
    jsonData.status?.numberOfSelectedClusters === 0 &&
    !list(jsonData.status?.decisionGroups).some(g => g.clusterCount > 0 || g.decisions?.length)
  );
}

export function decisionCoverage(placements: Placement[], decisions: PlacementDecision[]) {
  const pending: Placement[] = [];
  const byPlacement = new Map<string, PlacementDecision[]>();
  const key = (cluster: string, ns: string, name: string) => [cluster, ns, name].join('/');
  for (const d of decisions) {
    const id = key(d.cluster, d.metadata.namespace, d.metadata.labels?.[placementLabel]);
    if (!byPlacement.has(id)) byPlacement.set(id, []);
    byPlacement.get(id).push(d);
  }
  const items = placements.flatMap(p => {
    const shards = byPlacement.get(key(p.cluster, p.metadata.namespace, p.metadata.name)) ?? [];
    if (completeReport(p, shards)) return shards;
    if (
      !p.metadata.deletionTimestamp &&
      (shards.length || p.jsonData.status?.numberOfSelectedClusters !== 0)
    )
      pending.push(p);
    return [];
  });
  return { items, pending };
}

export function completeReports(placements: Placement[], decisions: PlacementDecision[]) {
  return decisionCoverage(placements, decisions).items;
}

export function emptySelections(placements: Placement[], pending: Placement[]) {
  return placements.filter(p => reportsNoClusters(p) && !pending.includes(p));
}

export function useDecisionReports(hub: string, namespace?: string | string[]) {
  const enabled = !Array.isArray(namespace) || namespace.length > 0;
  const scope = { clusters: enabled ? [hub] : [], namespace };
  const parents = scopedList(Placement.useList(scope), hub);
  const decisions = scopedList(PlacementDecision.useList(scope), hub);
  const error = parents.error || decisions.error;
  const loading = parents.isFetching || decisions.isFetching || !parents.items || !decisions.items;
  const coverage =
    !error && !loading ? decisionCoverage(parents.items, decisions.items) : undefined;
  return {
    error,
    items: coverage?.items ?? null,
    pending: coverage?.pending ?? [],
    empty: coverage ? emptySelections(parents.items, coverage.pending) : [],
    placements: coverage ? parents.items : undefined,
    isFetching: loading,
    resource: parents.error ? 'Placement' : 'PlacementDecision',
    sources: { Placement: parents, PlacementDecision: decisions },
  };
}
