import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import AddOnLink from '../common/AddOnLink';
import { YamlDiff } from '../common/ChangePreview';
import { Expandable } from '../common/Expandable';
import ManagedClusterLink from '../common/ManagedClusterLink';
import { CreateResource } from '../common/ResourceActions';
import {
  isResourceListLoading,
  readableItems,
  ResourceErrorNotice,
  scopedList,
} from '../common/ResourceState';
import { SpecEditor, toYaml } from '../common/SpecEditor';
import ManifestsSection from '../manifestwork/ManifestsSection';
import { WorkSettings } from '../manifestwork/WorkSettings';
import {
  addonConfigurationReferences,
  defaultConfigEntries,
  installationConfigEntries,
} from '../map/references';
import { addonGroup, list, ResourceObject } from '../map/resources';
import {
  AddOnDeploymentConfig,
  AddOnTemplate,
  ClusterManagementAddOn,
  ManagedClusterAddOn,
} from '../resources';
import { InstallationChecks } from './InstallationChecks';

type Configuration = AddOnTemplate | AddOnDeploymentConfig;

export function configurationUsage(
  data: Partial<ResourceObject>,
  resource: string,
  name: string,
  namespace?: string
) {
  const { spec, status } = data;
  const refs = [
    ...addonConfigurationReferences(defaultConfigEntries(data), 'Default configuration'),
    ...[
      ...installationConfigEntries(data),
      ...list(spec?.installStrategy?.placements).flatMap(p => list(p.configs)),
      ...list(status?.installProgressions).flatMap(p => list(p.configReferences)),
    ].flatMap(c => [
      ...addonConfigurationReferences([c]),
      ...['defaultConfig', 'desiredConfig', 'lastAppliedConfig', 'lastKnownGoodConfig'].flatMap(
        key =>
          c[key]
            ? addonConfigurationReferences([
                { group: c.group, resource: c.resource, [key]: c[key] },
              ])
            : []
      ),
    ]),
  ];
  const matches = refs.filter(
    r =>
      r.group === addonGroup &&
      r.resource === resource &&
      r.name === name &&
      (r.namespace || '') === (namespace || '')
  );
  return [...new Set(matches.map(m => m.relation))];
}

function Usage({ item, draft }: { item: Configuration; draft?: Record<string, any> }) {
  const { t } = useTranslation();
  const clusters = [item.cluster];
  const addons = scopedList(ClusterManagementAddOn.useList({ clusters }));
  const installed = scopedList(ManagedClusterAddOn.useList({ clusters }), item.cluster);
  const usage = (addon: ClusterManagementAddOn | ManagedClusterAddOn) =>
    configurationUsage(
      addon.jsonData,
      item._class().apiName,
      item.metadata.name,
      item.metadata.namespace
    );
  const definitions = readableItems(addons).filter(a => usage(a).length);
  const instances = readableItems(installed).filter(
    a => usage(a).length || definitions.some(d => d.metadata.name === a.metadata.name)
  );
  return (
    <>
      <h4>{t('Add-ons referencing this configuration')}</h4>
      {addons.error && (
        <ResourceErrorNotice error={addons.error} resource="ClusterManagementAddOn" />
      )}
      {installed.error && (
        <ResourceErrorNotice error={installed.error} resource="ManagedClusterAddOn" />
      )}
      {(isResourceListLoading(addons) || isResourceListLoading(installed)) &&
        !addons.error &&
        !installed.error &&
        t('Loading…')}
      <SimpleTable
        data={[...definitions, ...instances]}
        columns={[
          {
            label: t('Add-on'),
            getter: r => <AddOnLink hub={item.cluster} name={r.metadata.name} />,
          },
          {
            label: t('Managed Cluster'),
            getter: r =>
              r.metadata.namespace ? (
                <ManagedClusterLink hub={item.cluster} name={r.metadata.namespace} />
              ) : (
                '-'
              ),
          },
          {
            label: t('Configuration'),
            getter: r =>
              usage(r)
                .map(u => t(u))
                .join(', ') || '-',
          },
          {
            label: t('Impact'),
            getter: r => {
              if (!r.metadata.namespace) return '-';
              const refs = list(r.jsonData.spec?.configs).filter(
                c => c.group === addonGroup && c.resource === item._class().apiName
              );
              const current = usage(r);
              const affected = refs.length
                ? refs.some(
                    c =>
                      c.name === item.metadata.name &&
                      (c.namespace || '') === (item.metadata.namespace || '')
                  )
                : current.some(u =>
                    [
                      'Desired configuration',
                      'Desired and applied configuration',
                      'Configuration update pending',
                    ].includes(u)
                  );
              return (
                <>
                  {affected
                    ? t('Uses this configuration')
                    : refs.length
                    ? t('Overridden')
                    : t('Unknown')}
                  {affected && item.kind === 'AddOnDeploymentConfig' && (
                    <Expandable title={t('Check nodes and images')}>
                      <InstallationChecks
                        item={r as ManagedClusterAddOn}
                        spec={draft ?? item.jsonData.spec}
                        currentRegistries={item.jsonData.spec?.registries}
                      />
                    </Expandable>
                  )}
                </>
              );
            },
          },
        ]}
      />
      <p>
        {t(
          'Visible references include defaults and previously applied versions. Actual rollout targets can change.'
        )}
      </p>
    </>
  );
}

function registrationPermissions(registrations: unknown) {
  return list(registrations).map(r =>
    r.type === 'CustomSigner'
      ? { signer: r.customSigner?.signerName, subject: r.customSigner?.subject }
      : {
          type: r.type,
          permissions: list(r.kubeClient?.hubPermissions).map(p =>
            p.type === 'CurrentCluster'
              ? { scope: p.type, clusterRole: p.currentCluster?.clusterRoleName }
              : {
                  scope: p.type,
                  namespace: p.singleNamespace?.namespace,
                  role: p.singleNamespace?.roleRef,
                }
          ),
        }
  );
}
export function ConfigurationDetails({
  item,
  disabled,
}: {
  item: Configuration;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const spec = item.jsonData.spec ?? {};
  const agent = spec.agentSpec;
  return (
    <>
      <SpecEditor
        item={item}
        disabled={disabled}
        preview={draft => (
          <>
            <Usage item={item} draft={draft} />
            {agent && (
              <>
                <h4>{t('Hub permissions')}</h4>
                <YamlDiff
                  before={toYaml(registrationPermissions(spec.registration))}
                  after={toYaml(registrationPermissions(draft.registration))}
                />
              </>
            )}
          </>
        )}
      />
      <CreateResource
        type={item.kind === 'AddOnTemplate' ? AddOnTemplate : AddOnDeploymentConfig}
        initial={spec}
        disabled={disabled}
      />
      {agent &&
        list(spec.registration).map((r, i) => (
          <div key={i}>
            <strong>{r.type}</strong> · {r.customSigner?.signerName}
            {r.customSigner?.subject && (
              <p>
                {t('Subject')} · {r.customSigner.subject.user || '-'} ·{' '}
                {list<string>(r.customSigner.subject.groups).join(', ')} ·{' '}
                {list<string>(r.customSigner.subject.organizationUnit).join(', ')}
              </p>
            )}
            {list(r.kubeClient?.hubPermissions).map((p, j) => (
              <p key={j}>
                {p.type} ·{' '}
                {p.type === 'CurrentCluster'
                  ? p.currentCluster?.clusterRoleName
                  : [
                      p.singleNamespace?.namespace,
                      p.singleNamespace?.roleRef?.kind,
                      p.singleNamespace?.roleRef?.name,
                    ].join('/')}
              </p>
            ))}
          </div>
        ))}
      <Usage item={item} />
      {agent ? (
        <>
          <h4>
            {t('Add-on')} · {spec.addonName}
          </h4>
          <WorkSettings spec={agent} />
          <ManifestsSection owner={item} manifests={agent.workload?.manifests ?? []} />
        </>
      ) : (
        <SimpleTable
          data={Object.entries({
            ...spec.nodePlacement,
            proxyConfig: spec.proxyConfig,
            resourceRequirements: spec.resourceRequirements,
            registries: spec.registries,
            customizedVariables: spec.customizedVariables,
            agentInstallNamespace: spec.agentInstallNamespace,
          }).filter(([, value]) => value !== undefined)}
          columns={[
            { label: t('Configuration'), getter: r => r[0] },
            {
              label: t('Value'),
              getter: r => <pre style={{ whiteSpace: 'pre-wrap' }}>{toYaml(r[1])}</pre>,
            },
          ]}
        />
      )}
    </>
  );
}
