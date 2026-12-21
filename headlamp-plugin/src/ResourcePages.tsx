import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import {
  ConditionsTable,
  DetailsGrid,
  Loader,
  SectionBox,
} from '@kinvolk/headlamp-plugin/lib/components/common';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import { ComponentType, ReactNode } from 'react';
import { ConfigurationDetails } from './addons/ConfigurationDetails';
import { AccountDetails, CreateAccess, Permissions } from './clusters/Access';
import { SetDetails } from './clusters/ClusterActions';
import { clusterLabel } from './clusters/clusterProfile';
import { ManagerDetails, ProfileDetails } from './clusters/HubDetails';
import { permissionStatus } from './clusters/permissionStatus';
import { conditionSummary } from './common/conditionStatus';
import { accountDeadline, tokenTiming } from './common/Expiry';
import OCMResourceList from './common/OCMResourceList';
import { CreateResource } from './common/ResourceActions';
import { accessLost, ResourceErrorNotice } from './common/ResourceState';
import { SpecEditor, toYaml } from './common/SpecEditor';
import { DetailCoordinates, useDetailCoordinates } from './common/useDetailCoordinates';
import { useNow } from './common/useNow';
import { useSelectedNamespaces } from './common/useSelectedNamespaces';
import { bindingFields, identityKey } from './common/writes';
import { useOCMPageClusters } from './helpers';
import { AppliedDetails } from './managed/Trace';
import { list } from './map/resources';
import { registerPage, registerPageRoute } from './pages';
import { CreateGovernance, Governance } from './policies/Governance';
import {
  AddOnDeploymentConfig,
  AddOnTemplate,
  AppliedManifestWork,
  ClusterManager,
  ClusterPermission,
  ClusterProfile,
  ManagedClusterSet,
  ManagedServiceAccount,
  PlacementBinding,
  PolicySet,
} from './resources';
import type { OCMPageName } from './sidebar';

function resourceView<T extends KubeObject>(
  resource: typeof KubeObject & { new (...args: any[]): T; apiVersion: string },
  sidebar: OCMPageName,
  Content: ComponentType<{ item: T; disabled: boolean }>,
  summary?: (item: T, t: ReturnType<typeof useTranslation>['t']) => string,
  create?: ReactNode
) {
  function Detail(selected: DetailCoordinates = {}) {
    const { t } = useTranslation();
    const { cluster, name, namespace } = useDetailCoordinates(selected);
    const [item, error] = resource.useGet<T>(name!, namespace, { cluster });
    if (!item || accessLost(error))
      return error ? (
        <ResourceErrorNotice resource={resource.kind} error={error} />
      ) : (
        <Loader title={t('Loading…')} />
      );
    return (
      <>
        {error && <ResourceErrorNotice resource={resource.kind} error={error} hasData />}
        <DetailsGrid
          noDefaultActions
          resourceType={resource}
          name={item.metadata.name}
          namespace={item.metadata.namespace}
          cluster={item.cluster}
          withEvents
          extraSections={[
            {
              id: 'ocm.resource',
              section: (
                <SectionBox title={resource.kind}>
                  <Content key={identityKey(item)} item={item} disabled={!!error} />
                </SectionBox>
              ),
            },
            {
              id: 'ocm.conditions',
              section:
                !(item instanceof ClusterPermission) && item.jsonData.status?.conditions?.length ? (
                  <SectionBox title={t('Conditions')}>
                    <ConditionsTable resource={item.jsonData} />
                  </SectionBox>
                ) : null,
            },
            {
              id: 'ocm.configuration',
              section: (
                <SectionBox title={t('Configuration')}>
                  <pre style={{ overflow: 'auto' }}>
                    {toYaml(
                      resource.kind === 'PlacementBinding'
                        ? bindingFields(item.jsonData)
                        : item.jsonData.spec ?? {}
                    )}
                  </pre>
                </SectionBox>
              ),
            },
          ]}
        />
      </>
    );
  }
  function Collection() {
    const now = useNow(resource.kind === ManagedServiceAccount.kind);
    const { t } = useTranslation();
    const clusters = useOCMPageClusters();
    const namespace = useSelectedNamespaces();
    const result = resource.useList<T>({
      clusters,
      namespace: resource.isNamespaced ? namespace : undefined,
    });
    return (
      <>
        {create}
        <OCMResourceList<T>
          id={'ocm-' + resource.apiName}
          namespaced={resource.isNamespaced}
          result={result}
          title={resource.kind}
          resource={resource.kind}
          empty={t('No matching resources.')}
          columns={[
            'name',
            'cluster',
            ...(resource.isNamespaced ? ['namespace' as const] : []),
            { label: t('Configuration'), getValue: i => summary?.(i, t) || '-' },
            {
              label: t('Status'),
              getValue: i => {
                if (i instanceof ClusterPermission) {
                  const { problems, pending, conditions } = permissionStatus(i.jsonData);
                  return (
                    problems.join(' / ') ||
                    (pending ? t('Waiting for RBAC Work') : conditionSummary(conditions))
                  );
                }
                const summary = conditionSummary(list(i.jsonData.status?.conditions));
                if (i instanceof ManagedServiceAccount) {
                  const { state } = tokenTiming(i, now);
                  if (state) return t(state) + ' · ' + summary;
                }
                return i.jsonData.status?.compliant || summary;
              },
            },
            'age',
          ]}
        />
      </>
    );
  }
  return { resource, sidebar, component: Detail, Collection };
}

const permissionView = resourceView(
  ClusterPermission,
  'ocm-access',
  ({ item, disabled }) => (
    <>
      <SpecEditor item={item} disabled={disabled} />
      <Permissions item={item} />
    </>
  ),
  i => Object.keys(i.jsonData.spec ?? {}).join(', '),
  <CreateAccess type={ClusterPermission} />
);
export const resourceViews = [
  resourceView(ManagedClusterSet, 'ocm-clustersets', SetDetails),
  resourceView(AppliedManifestWork, 'ocm-managed', AppliedDetails),
  resourceView(
    AddOnTemplate,
    'ocm-addontemplates',
    ConfigurationDetails,
    i => i.jsonData.spec?.addonName,
    <CreateResource
      type={AddOnTemplate}
      initial={{ addonName: '', agentSpec: { workload: { manifests: [] } }, registration: [] }}
    />
  ),
  resourceView(
    AddOnDeploymentConfig,
    'ocm-addondeploymentconfigs',
    ConfigurationDetails,
    i => Object.keys(i.jsonData.spec ?? {}).join(', '),
    <CreateResource
      type={AddOnDeploymentConfig}
      initial={{ nodePlacement: { nodeSelector: {} } }}
    />
  ),
  resourceView(
    ClusterManager,
    'ocm-hub',
    ManagerDetails,
    i => i.jsonData.spec?.deployOption?.mode || 'Default'
  ),
  resourceView(
    ClusterProfile,
    'ocm-hub',
    ProfileDetails,
    i => i.metadata.labels?.[clusterLabel] || i.jsonData.spec?.displayName
  ),
  resourceView(
    ManagedServiceAccount,
    'ocm-access',
    AccountDetails,
    (i, t) =>
      [
        t('Token expiry') + ' · ' + (i.jsonData.status?.expirationTimestamp || '-'),
        t('Account deletion eligibility') + ' · ' + (accountDeadline(i.jsonData) || '-'),
      ].join(' / '),
    <CreateAccess type={ManagedServiceAccount} />
  ),
  permissionView,
  resourceView(
    PolicySet,
    'ocm-policysets',
    Governance,
    i => list(i.jsonData.spec?.policies).join(', '),
    <CreateGovernance type={PolicySet} />
  ),
  resourceView(
    PlacementBinding,
    'ocm-placementbindings',
    Governance,
    i => [i.jsonData.placementRef?.name, ...list(i.jsonData.subjects).map(s => s.name)].join(' · '),
    <CreateGovernance type={PlacementBinding} />
  ),
];

export function registerResourcePages() {
  const pages = [
    ['ocm-hub', 'Hub & Profiles'],
    ['ocm-access', 'Access'],
    ['ocm-addontemplates', 'Add-on Templates'],
    ['ocm-addondeploymentconfigs', 'Add-on Configs'],
    ['ocm-policysets', 'Policy Sets'],
    ['ocm-placementbindings', 'Placement Bindings'],
  ] as const;
  for (const [page, label] of pages) {
    registerPage(page, label, () =>
      resourceViews
        .filter(view => view.sidebar === page)
        .map(({ resource, Collection }) => <Collection key={resource.kind} />)
    );
  }
  for (const { resource, component: Detail, sidebar } of resourceViews) {
    const segment = resource === ManagedClusterSet ? 'clustersets' : resource.apiName;
    registerPageRoute(
      sidebar,
      '/ocm/' + segment + (resource.isNamespaced ? '/:namespace' : '') + '/:name',
      resource.kind,
      () => <Detail />,
      resource.detailsRoute
    );
  }
}
