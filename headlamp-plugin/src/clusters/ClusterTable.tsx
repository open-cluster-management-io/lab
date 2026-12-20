import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import OCMResourceList from '../common/OCMResourceList';
import { type ResourceListResult } from '../common/ResourceState';
import { useConditionColumn } from '../common/StatusLabel';
import type { ManagedCluster } from '../resources';

export function ClusterTable({ clusters }: { clusters: ResourceListResult<ManagedCluster> }) {
  const { t } = useTranslation();
  const conditionColumn = useConditionColumn();
  return (
    <OCMResourceList<ManagedCluster>
      id="ocm-managedclusters"
      title={t('Managed Clusters')}
      result={clusters}
      resource={t('managed clusters')}
      empty={t('No managed clusters.')}
      columns={[
        'name',
        'cluster',
        {
          label: t('Role'),
          getValue: cluster =>
            cluster.metadata.labels?.['local-cluster']?.toLowerCase() === 'true'
              ? t('Hub')
              : t('Managed'),
        },
        conditionColumn(
          t('Status'),
          'ManagedClusterConditionAvailable',
          t('Available'),
          t('Unavailable')
        ),
        conditionColumn(t('Joined'), 'ManagedClusterJoined', t('Joined'), t('Not joined')),
        { label: t('K8s Version'), getValue: cluster => cluster.kubernetesVersion || '—' },
        { label: t('CPU'), getValue: cluster => cluster.cpuCapacity || '—' },
        { label: t('Memory'), getValue: cluster => cluster.memoryCapacity || '—' },
        'age',
      ]}
    />
  );
}
