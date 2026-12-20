import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import OCMResourceList from '../common/OCMResourceList';
import { hubListState, ResourceErrorNotice, watchWarning } from '../common/ResourceState';
import { getConditionStatus, useOCMPageClusters } from '../helpers';
import { ClusterManagementAddOn, ManagedClusterAddOn } from '../resources';

export default function AddOnList() {
  const { t } = useTranslation();
  const clusters = useOCMPageClusters();
  const addons = ClusterManagementAddOn.useList({ clusters });
  const clusterAddons = ManagedClusterAddOn.useList({ clusters });
  const relatedError = clusterAddons.error ?? watchWarning(clusterAddons);

  const installationsByHubAndName = new Map<string, InstanceType<typeof ManagedClusterAddOn>[]>();
  clusterAddons.items?.forEach((ca: InstanceType<typeof ManagedClusterAddOn>) => {
    const key = JSON.stringify([ca.cluster, ca.metadata.name]);
    const list = installationsByHubAndName.get(key) ?? [];
    list.push(ca);
    installationsByHubAndName.set(key, list);
  });

  return (
    <>
      {relatedError && (
        <ResourceErrorNotice
          error={relatedError}
          resource={t('managed cluster add-ons')}
          hasData={!!clusterAddons.items?.length}
        />
      )}
      <OCMResourceList<ClusterManagementAddOn>
        id="ocm-clustermanagementaddons"
        title={t('Add-ons')}
        result={addons}
        relatedList={clusterAddons}
        resource={t('add-ons')}
        empty={t('No add-ons found.')}
        columns={[
          {
            id: 'name',
            label: t('Name'),
            getValue: a => a.displayName,
            render: a => <Link kubeObject={a}>{a.displayName}</Link>,
          },
          'cluster',
          {
            label: t('Install Strategy'),
            getValue: (a: InstanceType<typeof ClusterManagementAddOn>) => a.installStrategy,
          },
          {
            label: t('Clusters'),
            getValue: (a: InstanceType<typeof ClusterManagementAddOn>) => {
              const state = hubListState(clusterAddons, a.cluster);
              if (state === 'unavailable') return t('Unavailable');
              if (state === 'loading') return t('Loading…');
              const cas =
                installationsByHubAndName.get(JSON.stringify([a.cluster, a.metadata.name])) ?? [];
              const available = cas.filter((ca: InstanceType<typeof ManagedClusterAddOn>) => {
                const cond = getConditionStatus(ca.jsonData.status?.conditions, 'Available');
                return cond?.status === 'True';
              }).length;
              return t('{{available}} / {{total}} available', { available, total: cas.length });
            },
          },
          'age',
        ]}
      />
    </>
  );
}
