import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SectionBox, SimpleTable, TileChart } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Box, useTheme } from '@mui/material';
import AddOnList from '../addons/AddOnList';
import { ClusterTable } from '../clusters/ClusterTable';
import { hubListError, isResourceListLoading, ResourceErrorNotice } from '../common/ResourceState';
import StatusLabel from '../common/StatusLabel';
import { getConditionStatus, useOCMPageConnections } from '../helpers';
import ManifestWorkList from '../manifestwork/ManifestWorkList';
import PlacementList from '../placements/PlacementList';
import { ClusterManager, ManagedCluster } from '../resources';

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
  const { items: clusters } = clusterResult;
  const clusterManagers = ClusterManager.useList({ clusters: hubs });
  const featureGates = (clusterManagers.items ?? [])
    // Do not display cached data from a connection that now requires sign-in.
    .filter(manager => hubListError(clusterManagers, manager.cluster)?.status !== 401)
    .flatMap(manager => manager.featureGates.map(gate => ({ ...gate, cluster: manager.cluster })));

  const total = clusters?.length ?? 0;
  const showFleetTiles =
    clusterResult.error?.status !== 401 &&
    (total > 0 || (!clusterResult.error && !isResourceListLoading(clusterResult)));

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
