import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { clusterLabel, inventoryGroup, isOCMManagedProfile } from '../clusters/clusterProfile';
import { isResourceListLoading, ResourceErrorNotice, scopedList } from '../common/ResourceState';
import { gateEnabled, useHubManager } from '../common/useHubManager';
import { decisionGroupIndexLabel, list } from '../map/resources';
import { ClusterProfile, Placement, PlacementDecision, SIGPlacementDecision } from '../resources';

interface SyncRow {
  name: string;
  state: string;
  detail?: string;
  cluster?: string;
  profile?: ClusterProfile;
}

const placementKey = inventoryGroup + '/placement-key';
const decisionKey = inventoryGroup + '/decision-key';
const indexKey = inventoryGroup + '/decision-index';

export function syncRows(
  placement: string,
  sources: PlacementDecision[],
  copies: SIGPlacementDecision[],
  profiles?: ClusterProfile[]
) {
  const rows: SyncRow[] = [];
  const mirrors = new Map(copies.map(c => [c.metadata.name, c]));
  const byName = new Map(profiles?.map(p => [p.metadata.name, p]));
  for (const source of sources) {
    const { name, namespace, uid, labels } = source.metadata;
    const mirror = mirrors.get(name);
    mirrors.delete(name);
    if (!source.decisions || source.metadata.deletionTimestamp) {
      rows.push({ name, state: 'Waiting for placement decisions' });
      continue;
    }
    if (!mirror) {
      rows.push({ name, state: 'SIG decision missing' });
      continue;
    }
    const owner = mirror.metadata.ownerReferences?.find(r => r.controller);
    const tags = mirror.metadata.labels;
    if (
      !isOCMManagedProfile(tags) ||
      !uid ||
      owner?.uid !== uid ||
      mirror.jsonData.schedulerName !== 'open-cluster-management'
    ) {
      rows.push({ name, state: 'Different scheduler or owner' });
      continue;
    }
    if (mirror.metadata.deletionTimestamp) {
      rows.push({ name, state: 'Deleting' });
      continue;
    }
    const differing = [
      [placementKey, placement],
      [decisionKey, placement],
      [indexKey, labels?.[decisionGroupIndexLabel]],
    ].filter(([key, value]) => tags[key] !== value);
    if (differing.length) {
      rows.push({
        name,
        state: 'Decision labels differ',
        detail: differing
          .map(([key, value]) => key + ' · ' + (value ?? '-') + ' → ' + (tags[key] ?? '-'))
          .join(', '),
      });
    }
    const expected = new Map(source.decisions.map(d => [d.clusterName, d.reason || '']));
    for (const decision of list(mirror.jsonData.decisions)) {
      const ref = decision.clusterProfileRef;
      const cluster = ref?.name;
      const profile = byName.get(cluster);
      if (ref?.namespace && ref.namespace !== namespace) {
        rows.push({
          name,
          cluster: ref.namespace + '/' + cluster,
          state: 'Different profile namespace',
        });
        continue;
      }
      if (!expected.has(cluster)) {
        rows.push({ name, cluster, state: 'Only in SIG decision', profile });
        continue;
      }
      const reason = expected.get(cluster);
      expected.delete(cluster);
      if ((decision.reason || '') !== reason)
        rows.push({
          name,
          cluster,
          state: 'Decision reasons differ',
          detail: (reason || '-') + ' → ' + (decision.reason || '-'),
          profile,
        });
      const state = !profiles
        ? 'Profile not verified'
        : !profile
        ? 'ClusterProfile missing'
        : !isOCMManagedProfile(profile.metadata.labels) ||
          profile.metadata.labels?.[clusterLabel] !== cluster ||
          profile.metadata.deletionTimestamp
        ? 'ClusterProfile mismatch'
        : 'In sync';
      if (state !== 'In sync' || (decision.reason || '') === reason)
        rows.push({ name, cluster, state, profile });
    }
    for (const cluster of expected.keys())
      rows.push({ name, cluster, state: 'Only in OCM decision', profile: byName.get(cluster) });
    if (
      !source.decisions.length &&
      !mirror.jsonData.decisions?.length &&
      !rows.some(r => r.name === name)
    )
      rows.push({ name, state: 'In sync' });
  }
  for (const {
    metadata: { name, labels },
  } of mirrors.values()) {
    if (isOCMManagedProfile(labels) && labels[placementKey] === placement)
      rows.push({ name, state: 'OCM decision missing' });
  }
  return rows;
}

export function DecisionSync({
  placement,
  sources,
}: {
  placement: Placement;
  sources: PlacementDecision[];
}) {
  const { t } = useTranslation();
  const hub = placement.cluster;
  const namespace = placement.metadata.namespace;
  const enabled = gateEnabled(useHubManager(hub), 'placementConfiguration', 'SIGPlacementDecision');
  const scope = { clusters: enabled === false ? [] : [hub], namespace };
  const copies = scopedList(SIGPlacementDecision.useList(scope), hub);
  const profiles = scopedList(ClusterProfile.useList(scope), hub);
  if (enabled === false) return <p>{t('SIGPlacementDecision is disabled on this hub.')}</p>;
  if (copies.error)
    return (
      <ResourceErrorNotice
        resource="multicluster.x-k8s.io/PlacementDecision"
        error={copies.error}
      />
    );
  if (isResourceListLoading(copies) || (!profiles.error && isResourceListLoading(profiles)))
    return <p>{t('Loading…')}</p>;
  const rows = syncRows(
    placement.metadata.name,
    sources,
    copies.items,
    profiles.error ? undefined : profiles.items
  );
  return (
    <>
      {enabled === undefined && (
        <p>{t('SIGPlacementDecision configuration is unknown. Missing copies may be expected.')}</p>
      )}
      {profiles.error && <ResourceErrorNotice resource="ClusterProfile" error={profiles.error} />}
      {rows.length ? (
        <SimpleTable
          data={rows}
          columns={[
            { label: 'PlacementDecision', datum: 'name' },
            {
              label: 'ClusterProfile',
              getter: r =>
                r.profile ? (
                  <Link
                    routeName="ocm-clusterprofile-detail"
                    params={{ cluster: hub, namespace, name: r.cluster }}
                  >
                    {r.cluster}
                  </Link>
                ) : (
                  r.cluster || '-'
                ),
            },
            {
              label: t('Status'),
              getter: r =>
                (r.state === 'In sync' ? t('Cluster in sync') : t(r.state)) +
                (r.detail ? ' · ' + r.detail : ''),
            },
          ]}
        />
      ) : (
        <p>{t('Waiting for placement decisions')}</p>
      )}
    </>
  );
}
