import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import {
  ConditionsTable,
  DetailsGrid,
  ResourceTable,
  SectionBox,
} from '@kinvolk/headlamp-plugin/lib/components/common';
import { Expandable } from '../common/Expandable';
import ManagedClusterLink from '../common/ManagedClusterLink';
import { filterScopedResource, useResourceRows } from '../common/OCMResourceList';
import {
  accessLost,
  isResourceListLoading,
  ResourceErrorNotice,
  ResourceListState,
  ResourceUnavailable,
  scopedList,
} from '../common/ResourceState';
import { SpecEditor } from '../common/SpecEditor';
import { useConditionColumn } from '../common/StatusLabel';
import { DetailCoordinates, useDetailCoordinates } from '../common/useDetailCoordinates';
import { identityKey } from '../common/writes';
import { getConditionStatus } from '../helpers';
import { ClusterManagementAddOn, ManagedClusterAddOn } from '../resources';
import { InstallationActions } from './AddOnActions';
import { AddOnProgress, ConfigProgress } from './AddOnProgress';
import { installationHealth } from './configuration';
import { discoveryMode } from './Hosting';
import { InstallImpact } from './InstallImpact';
import { Lifecycle } from './Lifecycle';

export default function AddOnDetail(selected: DetailCoordinates = {}) {
  const { t } = useTranslation();
  const conditionColumn = useConditionColumn();
  const { namespace, name, cluster: connection } = useDetailCoordinates(selected);
  const [addon, error] = ClusterManagementAddOn.useGet(name!, namespace, { cluster: connection });
  const clusterAddons = scopedList(
    ManagedClusterAddOn.useList({
      clusters: addon ? [addon.cluster] : [],
      fieldSelector: `metadata.name=${name}`,
    }),
    addon?.cluster
  );

  const installations = useResourceRows(clusterAddons.items, {
    items: addon ? [addon] : null,
    error: error || clusterAddons.error,
  });

  if (!addon || accessLost(error)) {
    return (
      <ResourceUnavailable
        title={t('Add-on')}
        resource={t('Add-on')}
        loading={t('Loading Add-on…')}
        error={error}
      />
    );
  }

  const issues = clusterAddons.error
    ? []
    : (installations ?? []).flatMap(i => {
        const { state, reason } = installationHealth(i.jsonData.status);
        return state === 'Available'
          ? []
          : [{ name: i.metadata.namespace, state, reason: reason?.message || reason?.reason }];
      });
  return (
    <>
      {error && <ResourceErrorNotice error={error} resource={t('Add-on')} hasData />}
      <DetailsGrid
        noDefaultActions
        resourceType={ClusterManagementAddOn}
        actions={[
          <SpecEditor
            key="strategy"
            item={addon}
            disabled={!!error}
            preview={(spec, reportRemoval) => (
              <InstallImpact
                reportRemoval={reportRemoval}
                name={addon.metadata.name}
                hub={addon.cluster}
                before={addon.jsonData.spec ?? {}}
                after={spec}
                installations={clusterAddons}
              />
            )}
          />,
        ]}
        name={addon.metadata.name}
        cluster={addon.cluster}
        namespace={addon.metadata.namespace}
        withEvents
        extraInfo={[
          {
            name: t('Display Name'),
            value: addon.displayName,
          },
          {
            name: t('Description'),
            value: addon.description || '-',
          },
          {
            name: t('Install Strategy'),
            value: addon.installStrategy,
          },
          { name: t('Hosted mode auto-discovery'), value: discoveryMode(addon) },
          {
            name: t('Clusters'),
            value: clusterAddons.error
              ? t('Unavailable')
              : isResourceListLoading(clusterAddons)
              ? t('Loading…')
              : String(clusterAddons.items?.length ?? 0),
          },
        ]}
        extraSections={[
          {
            id: 'ocm.cluster-status',
            section: (
              <SectionBox title={t('Cluster Status')}>
                <AddOnProgress addon={addon} />
                {addon.installStrategy === 'Placements' && (
                  <Expandable title={t('Expected installations')}>
                    <InstallImpact
                      hub={addon.cluster}
                      before={addon.jsonData.spec}
                      after={addon.jsonData.spec}
                      installations={clusterAddons}
                    />
                  </Expandable>
                )}
                {!!issues.length && (
                  <Expandable title={t('Needs attention') + ' (' + issues.length + ')'}>
                    {issues.map(r => (
                      <p key={r.name}>
                        <ManagedClusterLink hub={addon.cluster} name={r.name} /> · {t(r.state)}{' '}
                        {r.reason}
                      </p>
                    ))}
                  </Expandable>
                )}
                <ResourceListState
                  result={{ ...clusterAddons, items: installations }}
                  resource={t('managed cluster add-ons')}
                  empty={t('This add-on has no managed cluster installations.')}
                >
                  {perCluster => (
                    <ResourceTable.default<typeof ManagedClusterAddOn>
                      id="ocm-addon-installations"
                      data={perCluster}
                      filterFunction={filterScopedResource}
                      enableRowSelection={false}
                      enableRowActions={false}
                      columns={[
                        {
                          label: t('Cluster'),
                          getValue: ca => ca.metadata.namespace,
                          render: ca => (
                            <ManagedClusterLink hub={ca.cluster} name={ca.metadata.namespace} />
                          ),
                        },
                        {
                          label: t('Lifecycle'),
                          getValue: ca => installationHealth(ca.jsonData.status).state,
                          render: ca => <Lifecycle item={ca} definition={addon} />,
                        },
                        conditionColumn(
                          t('Available'),
                          'Available',
                          t('Available'),
                          t('Unavailable')
                        ),
                        conditionColumn(t('Configured'), 'Configured'),
                        {
                          label: t('Degraded'),
                          getValue: ca =>
                            getConditionStatus(ca.jsonData.status?.conditions, 'Degraded')
                              ?.status || '-',
                        },
                        {
                          label: t('Configuration'),
                          getValue: () => '',
                          render: ca => (
                            <ConfigProgress
                              hub={addon.cluster}
                              configs={ca.jsonData.status?.configReferences}
                            />
                          ),
                        },
                        {
                          label: t('Actions'),
                          getValue: () => '',
                          render: ca => (
                            <InstallationActions
                              key={identityKey(ca)}
                              definition={addon}
                              item={ca}
                              disabled={!!error || !!clusterAddons.error}
                            />
                          ),
                        },
                        {
                          label: t('Install Namespace'),
                          getValue: ca => ca.installNamespace,
                        },
                      ]}
                    />
                  )}
                </ResourceListState>
              </SectionBox>
            ),
          },
          {
            id: 'ocm.conditions',
            section: (
              <SectionBox title={t('Conditions')}>
                <ConditionsTable resource={addon.jsonData} />
                {clusterAddons.error?.status !== 401 &&
                  clusterAddons.items?.map(ca => (
                    <div key={ca.metadata.uid ?? ca.metadata.namespace}>
                      <h4>{ca.metadata.namespace}</h4>
                      <ConditionsTable resource={ca.jsonData} />
                    </div>
                  ))}
              </SectionBox>
            ),
          },
        ]}
      />
    </>
  );
}
