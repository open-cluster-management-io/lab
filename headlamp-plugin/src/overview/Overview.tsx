import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SectionBox, SimpleTable, TileChart } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Box, MenuItem, TextField, useTheme } from '@mui/material';
import { useState } from 'react';
import AddOnList from '../addons/AddOnList';
import { ClusterTable } from '../clusters/ClusterTable';
import { Expandable } from '../common/Expandable';
import ManagedClusterLink from '../common/ManagedClusterLink';
import {
  hubListError,
  hubListState,
  isResourceListLoading,
  ResourceErrorNotice,
  ResourceListResult,
  scopedList,
  signedInItems,
  watchWarning,
} from '../common/ResourceState';
import StatusLabel from '../common/StatusLabel';
import { getConditionStatus, useOCMPageConnections } from '../helpers';
import { quantity } from '../managed/declaredFields';
import ManifestWorkList from '../manifestwork/ManifestWorkList';
import { clusterSetContains } from '../map/resources';
import PlacementList from '../placements/PlacementList';
import { ClusterManager, ManagedCluster, ManagedClusterSet } from '../resources';

/** A Headlamp overview tile with a count of clusters in one state out of all clusters. */
function ClusterStateTile({
  title,
  total,
  good,
  bad,
  goodLabel,
  badLabel,
}: {
  title: string;
  total: number;
  good: number;
  bad: number;
  goodLabel: string;
  badLabel: string;
}) {
  const { t } = useTranslation();
  const theme = useTheme();
  return (
    <TileChart
      title={title}
      total={total}
      label={`${good} / ${total}`}
      legend={`${good} ${goodLabel}${bad ? `, ${bad} ${badLabel}` : ''}`}
      data={[
        { name: goodLabel, value: good, fill: theme.palette.success.main },
        { name: badLabel, value: bad, fill: theme.palette.error.main },
        { name: t('unknown'), value: total - good - bad, fill: theme.palette.grey[500] },
      ]}
    />
  );
}

export default function Overview() {
  const { t } = useTranslation();
  const { clusters: hubs, label } = useOCMPageConnections();
  const clusterResult = ManagedCluster.useList({ clusters: hubs });
  const clusters = signedInItems(clusterResult);
  const clusterManagers = scopedList(ClusterManager.useList({ clusters: hubs }));
  const featureGates = (clusterManagers.items ?? [])
    // Do not display cached data from a connection that now requires sign-in.
    .filter(manager => hubListError(clusterManagers, manager.cluster)?.status !== 401)
    .flatMap(manager => manager.featureGates.map(gate => ({ ...gate, cluster: manager.cluster })));

  const total = clusters?.length ?? 0;
  const showFleetTiles =
    !watchWarning(clusterResult) &&
    (total > 0 || (!clusterResult.error && !isResourceListLoading(clusterResult)));
  const incomplete =
    !!clusterResult.error ||
    isResourceListLoading(clusterResult) ||
    (hubs ?? []).some(hub => hubListState(clusterResult, hub) !== 'ready');

  let availableCount = 0;
  let unavailableCount = 0;
  let joinedCount = 0;
  let notJoinedCount = 0;

  clusters?.forEach((cluster: InstanceType<typeof ManagedCluster>) => {
    const available = getConditionStatus(
      cluster.jsonData.status?.conditions,
      'ManagedClusterConditionAvailable'
    );
    const joined = getConditionStatus(cluster.jsonData.status?.conditions, 'ManagedClusterJoined');

    if (available?.status === 'True') availableCount++;
    else if (available?.status === 'False') unavailableCount++;

    if (joined?.status === 'True') joinedCount++;
    else if (joined?.status === 'False') notJoinedCount++;
  });

  return (
    <>
      {showFleetTiles && (
        <SectionBox title={t('Fleet Overview')}>
          {incomplete && <p>{t('Results are incomplete.')}</p>}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            <Box sx={{ width: 300 }}>
              <ClusterStateTile
                title={t('Availability')}
                total={total}
                good={availableCount}
                bad={unavailableCount}
                goodLabel={t('available')}
                badLabel={t('unavailable')}
              />
            </Box>
            <Box sx={{ width: 300 }}>
              <ClusterStateTile
                title={t('Join Status')}
                total={total}
                good={joinedCount}
                bad={notJoinedCount}
                goodLabel={t('joined')}
                badLabel={t('not joined')}
              />
            </Box>
          </Box>
        </SectionBox>
      )}

      <ClusterTable clusters={clusterResult} />
      <Box sx={{ mx: 2, mb: 4 }}>
        <Expandable title={t('Kubernetes versions and capacity by cluster set')}>
          <FleetCapacity hubs={hubs ?? []} members={clusterResult} />
        </Expandable>
      </Box>

      <PlacementList />
      <ManifestWorkList />
      <AddOnList />

      {(clusterManagers.error || featureGates.length > 0) && (
        <SectionBox title={t('Feature Gates')}>
          {clusterManagers.error && (
            <ResourceErrorNotice
              error={clusterManagers.error}
              resource={t('cluster managers')}
              hasData={featureGates.length > 0}
            />
          )}
          {featureGates.length > 0 && (
            <SimpleTable
              data={featureGates}
              columns={[
                ...((hubs?.length ?? 0) > 1
                  ? [
                      {
                        label: t('Cluster'),
                        getter: (gate: { cluster: string }) => label(gate.cluster),
                      },
                    ]
                  : []),
                { label: t('Component'), getter: gate => gate.component },
                { label: t('Feature'), getter: gate => gate.feature },
                {
                  label: t('Mode'),
                  getter: gate => (
                    <StatusLabel status={gate.mode === 'Enable' ? 'success' : 'unknown'}>
                      {gate.mode}
                    </StatusLabel>
                  ),
                },
              ]}
            />
          )}
        </SectionBox>
      )}
    </>
  );
}

export function capacityTotals(
  members: ManagedCluster[],
  field: 'capacity' | 'allocatable',
  resource: 'cpu' | 'memory'
) {
  let total = 0;
  let missing = 0;
  for (const m of members) {
    const value = Number(quantity(m.jsonData.status?.[field]?.[resource]));
    if (!Number.isFinite(value) || value < 0) missing++;
    else total += value;
  }
  return { total: resource === 'memory' ? total / 1024 ** 3 : total, missing };
}
function FleetCapacity({
  hubs,
  members,
}: {
  hubs: string[];
  members: ResourceListResult<ManagedCluster>;
}) {
  const { t } = useTranslation();
  const { label } = useOCMPageConnections();
  const sets = ManagedClusterSet.useList({ clusters: hubs });
  const [selection, setSelection] = useState<string[]>([]);
  const options = (sets.items ?? []).filter(
    s => !s.metadata.deletionTimestamp && hubListState(sets, s.cluster) === 'ready'
  );
  const id = (s: ManagedClusterSet) => JSON.stringify([s.cluster, s.metadata.uid]);
  const rows = hubs.flatMap(hub => {
    if (hubListState(members, hub) !== 'ready') return [];
    const all = (members.items ?? []).filter(
      m => m.cluster === hub && !m.metadata.deletionTimestamp
    );
    const groups = options
      .filter(s => s.cluster === hub && (!selection.length || selection.includes(id(s))))
      .map(s => ({
        hub,
        name: s.metadata.name,
        members: all.filter(m => clusterSetContains(s.jsonData, m.jsonData)),
      }));
    const seen = new Set<ManagedCluster>();
    const overlap = new Set<ManagedCluster>();
    for (const group of groups)
      for (const m of group.members) {
        if (seen.has(m)) overlap.add(m);
        seen.add(m);
      }
    return [
      ...(selection.length
        ? groups.length
          ? [{ hub, name: t('Selected sets'), members: [...seen] }]
          : []
        : [{ hub, name: t('All clusters'), members: all }]),
      ...groups,
    ].map(group => ({ ...group, overlap: group.members.filter(m => overlap.has(m)) }));
  });
  const resource = (
    group: ManagedCluster[],
    field: 'capacity' | 'allocatable',
    key: 'cpu' | 'memory'
  ) => {
    const { total, missing } = capacityTotals(group, field, key);
    return (
      (missing === group.length
        ? '-'
        : total.toLocaleString(undefined, { maximumFractionDigits: 3 })) +
      (missing ? ' · ' + t('Unreported') + ' ' + missing : '')
    );
  };
  return (
    <>
      {hubs.map(
        hub =>
          [members, sets].some(r => hubListState(r, hub) !== 'ready') && (
            <p key={hub}>
              {label(hub)} · {t('Results are incomplete.')}
            </p>
          )
      )}
      <TextField
        select
        size="small"
        sx={{ minWidth: 240 }}
        label={t('Cluster sets')}
        value={selection}
        SelectProps={{ multiple: true }}
        onChange={e =>
          setSelection(typeof e.target.value === 'string' ? [e.target.value] : e.target.value)
        }
      >
        {options.map(s => (
          <MenuItem key={id(s)} value={id(s)}>
            {label(s.cluster)} / {s.metadata.name}
          </MenuItem>
        ))}
      </TextField>
      <p>
        {t(
          'Set totals may overlap. Hub totals count each cluster once. Allocatable does not subtract scheduled workloads.'
        )}
      </p>
      <SimpleTable
        data={rows}
        columns={[
          { label: t('Hub'), getter: r => label(r.hub) },
          { label: t('Cluster set'), getter: r => r.name },
          { label: t('Members'), getter: r => r.members.length },
          {
            label: t('Overlapping members'),
            getter: r => (
              <span title={r.overlap.map(m => m.metadata.name).join(', ')}>{r.overlap.length}</span>
            ),
          },
          {
            label: t('Kubernetes version'),
            getter: r => {
              const versions = new Map<string, ManagedCluster[]>();
              for (const m of r.members) {
                const v = m.kubernetesVersion || t('Unreported');
                if (!versions.has(v)) versions.set(v, []);
                versions.get(v).push(m);
              }
              return [...versions].map(([v, group]) => (
                <details key={v}>
                  <summary>
                    {v} · {group.length}
                  </summary>
                  {group.map(m => (
                    <div key={m.metadata.uid}>
                      <ManagedClusterLink hub={m.cluster} name={m.metadata.name} />
                    </div>
                  ))}
                </details>
              ));
            },
          },
          { label: 'CPU · capacity', getter: r => resource(r.members, 'capacity', 'cpu') },
          { label: 'CPU · allocatable', getter: r => resource(r.members, 'allocatable', 'cpu') },
          { label: 'GiB · capacity', getter: r => resource(r.members, 'capacity', 'memory') },
          { label: 'GiB · allocatable', getter: r => resource(r.members, 'allocatable', 'memory') },
        ]}
      />
    </>
  );
}
