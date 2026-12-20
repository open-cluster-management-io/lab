import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import {
  ConditionsTable,
  DetailsGrid,
  SectionBox,
  SimpleTable,
} from '@kinvolk/headlamp-plugin/lib/components/common';
import { accessLost, ResourceErrorNotice, ResourceUnavailable } from '../common/ResourceState';
import { SpecEditor } from '../common/SpecEditor';
import { ConditionStatusLabel } from '../common/StatusLabel';
import { DetailCoordinates, useDetailCoordinates } from '../common/useDetailCoordinates';
import { identityKey } from '../common/writes';
import { getConditionStatus } from '../helpers';
import { ManagedCluster } from '../resources';
import { ClusterActions } from './ClusterActions';
import ClusterDashboard from './ClusterDashboard';
import GoToCluster from './GoToCluster';
import JoinCluster from './JoinCluster';
import { SpokeReports } from './SpokeReports';

export default function ClusterDetail(selected: DetailCoordinates = {}) {
  const { t } = useTranslation();
  const { namespace, name, cluster: connection } = useDetailCoordinates(selected);
  const [cluster, error] = ManagedCluster.useGet(name!, namespace, { cluster: connection });

  if (!cluster || accessLost(error)) {
    return (
      <ResourceUnavailable
        title={t('Managed Cluster')}
        resource={t('Managed cluster')}
        loading={t('Loading Managed cluster…')}
        error={error}
      />
    );
  }

  const available = getConditionStatus(
    cluster.jsonData.status?.conditions,
    'ManagedClusterConditionAvailable'
  );
  const joined = getConditionStatus(cluster.jsonData.status?.conditions, 'ManagedClusterJoined');

  return (
    <>
      {error && <ResourceErrorNotice error={error} resource={t('Managed cluster')} hasData />}
      <DetailsGrid
        noDefaultActions
        resourceType={ManagedCluster}
        name={cluster.metadata.name}
        cluster={cluster.cluster}
        namespace={cluster.metadata.namespace}
        withEvents
        actions={[
          <ClusterActions
            key={identityKey(cluster) + '-actions'}
            item={cluster}
            disabled={!!error}
          />,
          <JoinCluster key={identityKey(cluster)} cluster={cluster} disabled={!!error} />,
          <SpecEditor key="create-work" item={cluster} createWork disabled={!!error} />,
          <GoToCluster
            key="go-to-cluster"
            hub={cluster.cluster}
            spokeName={cluster.metadata.name}
          />,
        ]}
        extraInfo={[
          {
            name: t('Status'),
            value: (
              <ConditionStatusLabel
                status={available?.status}
                whenTrue={t('Available')}
                whenFalse={t('Unavailable')}
              />
            ),
          },
          {
            name: t('Joined'),
            value: (
              <ConditionStatusLabel
                status={joined?.status}
                whenTrue={t('Joined')}
                whenFalse={t('Not Joined')}
              />
            ),
          },
          {
            name: t('Kubernetes Version'),
            value: cluster.kubernetesVersion || '-',
          },
          {
            name: t('Hub Accepts Client'),
            value:
              cluster.jsonData.spec?.hubAcceptsClient === true
                ? t('Yes')
                : cluster.jsonData.spec?.hubAcceptsClient === false
                ? t('No')
                : '-',
          },
          {
            name: t('Lease Duration'),
            value: cluster.jsonData.spec?.leaseDurationSeconds
              ? `${cluster.jsonData.spec.leaseDurationSeconds}s`
              : '-',
          },
        ]}
        extraSections={[
          {
            id: 'ocm.cluster-operations',
            section: (
              <ClusterDashboard
                key={identityKey(cluster)}
                cluster={cluster}
                disabled={!!error || !!cluster.metadata.deletionTimestamp}
              />
            ),
          },
          {
            id: 'ocm.capacity',
            section: (
              <SectionBox title={t('Capacity & Allocatable')}>
                <SimpleTable
                  data={Object.keys(cluster.jsonData.status?.capacity ?? {}).map(key => ({
                    resource: key,
                    capacity: cluster.jsonData.status?.capacity?.[key] ?? '-',
                    allocatable: cluster.jsonData.status?.allocatable?.[key] ?? '-',
                  }))}
                  columns={[
                    { label: t('Resource'), getter: (row: { resource: string }) => row.resource },
                    { label: t('Capacity'), getter: (row: { capacity: string }) => row.capacity },
                    {
                      label: t('Allocatable'),
                      getter: (row: { allocatable: string }) => row.allocatable,
                    },
                  ]}
                />
              </SectionBox>
            ),
          },
          {
            id: 'ocm.cluster-claims',
            section: <SpokeReports cluster={cluster} />,
          },
          {
            id: 'ocm.taints',
            section:
              cluster.jsonData.spec?.taints?.length > 0 ? (
                <SectionBox title={t('Taints')}>
                  <SimpleTable
                    data={cluster.jsonData.spec.taints}
                    columns={[
                      { label: t('Key'), getter: (row: { key: string }) => row.key },
                      { label: t('Value'), getter: (row: { value: string }) => row.value ?? '-' },
                      { label: t('Effect'), getter: (row: { effect: string }) => row.effect },
                    ]}
                  />
                </SectionBox>
              ) : null,
          },
          {
            id: 'ocm.conditions',
            section: (
              <SectionBox title={t('Conditions')}>
                <ConditionsTable resource={cluster.jsonData} />
              </SectionBox>
            ),
          },
        ]}
      />
    </>
  );
}
