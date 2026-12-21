import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import { DeploymentReport } from '../common/DeploymentReport';
import { Expandable } from '../common/Expandable';
import {
  hubListSettled,
  ResourceErrorNotice,
  ResourceListResult,
  scopedList,
} from '../common/ResourceState';
import { workState } from '../manifestwork/status';
import { list } from '../map/resources';
import { ManifestWork } from '../resources';
import { useHeadlampClustersForSpoke } from './headlampClustersForSpoke';

const managerName = 'managed-serviceaccount-addon-manager';
const addonLabel = 'open-cluster-management.io/addon-name';

function controllerGate(deployment: Record<string, any>, member?: string) {
  const role = member ? 'agent' : 'manager';
  const containers = list(deployment.spec?.template?.spec?.containers);
  const commands = containers
    .map(c => [...list<string>(c.command), ...list<string>(c.args)])
    .flatMap(args => {
      if (args[0] === '/msa' && args[1] === role) return [args.slice(2)];
      if (args[0] === '/' + role) return [args.slice(1)];
      return [];
    });
  if (commands.length !== 1) return;
  const args = commands[0];
  if (args.some(arg => typeof arg !== 'string')) return;
  const flags = new Map<string, string>();
  const gates = new Map<string, string>();
  for (let i = 0; i < args.length; i++) {
    const [flag, ...parts] = args[i].split('=');
    if (!['--cluster-name', '--deploy-mode', '--feature-gates'].includes(flag)) continue;
    const value = parts.length ? parts.join('=') : args[++i];
    if (!value || value.includes('$')) return;
    if (flag === '--feature-gates') {
      for (const pair of value.split(',')) {
        const [key, enabled] = pair.trim().split('=');
        gates.set(key, enabled);
      }
    } else flags.set(flag, value);
  }
  if (member && flags.get('--cluster-name') !== member) return;
  // AddOnTemplate managers skip the TTL controller. The agent may still run it.
  if (!member && flags.get('--deploy-mode') === 'AddOnTemplate') return false;
  const value = gates.get('EphemeralIdentity') ?? gates.get('AllAlpha') ?? 'false';
  if (['true', 'True', 'TRUE', '1', 't', 'T'].includes(value)) return true;
  if (['false', 'False', 'FALSE', '0', 'f', 'F'].includes(value)) return false;
}

export function identityControllers(
  managers: ResourceListResult<KubeObject>,
  works: ResourceListResult<ManifestWork>
) {
  const agents = new Map<string, ManifestWork[]>();
  for (const work of works.items ?? []) {
    const { labels, namespace, deletionTimestamp } = work.metadata;
    if (deletionTimestamp || labels?.[addonLabel] !== 'managed-serviceaccount') continue;
    const member = labels['open-cluster-management.io/addon-namespace'] || namespace;
    const key = work.cluster + '/' + member;
    const manifests = list(work.jsonData.spec?.workload?.manifests);
    if (!manifests.some(isAgent)) continue;
    if (!agents.has(key)) agents.set(key, []);
    agents.get(key).push(work);
  }
  function isAgent(m: Record<string, any>) {
    return (
      m.apiVersion === 'apps/v1' &&
      m.kind === 'Deployment' &&
      m.metadata?.name === 'managed-serviceaccount-addon-agent'
    );
  }
  return (hub: string, member: string) => {
    const matches = managers.items?.filter(
      m => m.cluster === hub && m.metadata.name === managerName && !m.metadata.deletionTimestamp
    );
    const manager = hubListSettled(managers, hub) && matches?.length === 1 ? matches[0] : undefined;
    const status = manager?.jsonData.status;
    const replicas = manager?.jsonData.spec?.replicas ?? 1;
    const managerReady =
      manager &&
      replicas > 0 &&
      status?.observedGeneration === manager.metadata.generation &&
      status?.updatedReplicas === replicas &&
      status?.availableReplicas === replicas &&
      status?.replicas === replicas;
    const managerEnabled = managerReady ? controllerGate(manager.jsonData) : undefined;
    const deliveries = agents.get(hub + '/' + member);
    const work = hubListSettled(works, hub) && deliveries?.length === 1 ? deliveries[0] : undefined;
    const deployments = list(work?.jsonData.spec?.workload?.manifests).filter(isAgent);
    const agentEnabled =
      work &&
      workState(work.jsonData) === 'Available' &&
      deployments.length === 1 &&
      deployments[0].spec?.replicas !== 0
        ? controllerGate(deployments[0], member)
        : undefined;
    const enabled =
      managerEnabled || agentEnabled
        ? true
        : managerEnabled === false && agentEnabled === false
        ? false
        : undefined;
    return { manager, managerEnabled, work, agentEnabled, enabled };
  };
}

export function useIdentityManagers(clusters: string[]) {
  return K8s.ResourceClasses.Deployment.useList({
    clusters,
    fieldSelector: 'metadata.name=' + managerName,
  });
}

export function EphemeralIdentity({ hub, member }: { hub: string; member: string }) {
  const { t } = useTranslation();
  const managers = scopedList(useIdentityManagers([hub]), hub);
  const works = scopedList(
    ManifestWork.useList({
      clusters: [hub],
      labelSelector: addonLabel + '=managed-serviceaccount',
    }),
    hub
  );
  const { manager, managerEnabled, work, agentEnabled, enabled } = identityControllers(
    managers,
    works
  )(hub, member);
  const state = (value: boolean | undefined) =>
    value === undefined ? t('Unknown') : value ? t('Enabled') : t('Disabled');
  return (
    <div>
      <strong>EphemeralIdentity · {state(enabled)}</strong>
      <div>
        {t('Hub manager')} · {state(managerEnabled)}{' '}
        {manager && (
          <Link kubeObject={manager}>
            {manager.metadata.namespace}/{manager.metadata.name}
          </Link>
        )}
      </div>
      <div>
        {t('Agent configuration from Work')} · {state(agentEnabled)}{' '}
        {work && (
          <Link kubeObject={work}>
            {work.metadata.namespace}/{work.metadata.name}
          </Link>
        )}
      </div>
      {work && (
        <Expandable title={t('Running identity agent')}>
          <RunningIdentity work={work} member={member} />
        </Expandable>
      )}
      {managers.error && <ResourceErrorNotice resource="Deployment" error={managers.error} />}
      {works.error && <ResourceErrorNotice resource="ManifestWork" error={works.error} />}
      {enabled === undefined && (
        <p>{t('The TTL deadline alone does not confirm automatic deletion.')}</p>
      )}
      {enabled === false && (
        <p>{t('Neither controller is configured to delete accounts at the TTL deadline.')}</p>
      )}
    </div>
  );
}

function RunningIdentity({ work, member }: { work: ManifestWork; member: string }) {
  const { t } = useTranslation();
  const connections = useHeadlampClustersForSpoke(work.cluster, work.metadata.namespace);
  const dep = list(work.jsonData.spec?.workload?.manifests).find(
    m => m.kind === 'Deployment' && m.metadata?.name === 'managed-serviceaccount-addon-agent'
  );
  if (!dep?.metadata.namespace || !connections.length)
    return <>{t('No verified spoke connection.')}</>;
  return (
    <>
      {connections.map(c => (
        <DeploymentReport
          key={c.name}
          cluster={c.name}
          namespace={dep.metadata.namespace}
          name={dep.metadata.name}
          inspect={data => {
            const state = controllerGate({ spec: { template: data } }, member);
            const expected = controllerGate(dep, member);
            return (
              'EphemeralIdentity · ' +
              (state === undefined ? t('Unknown') : state ? t('Enabled') : t('Disabled')) +
              (expected !== undefined && state !== undefined && expected !== state
                ? ' · ' + t('Differs from the Work')
                : '')
            );
          }}
        />
      ))}
    </>
  );
}
