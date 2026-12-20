import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import { connectionAllowsNamespace } from '../common/connectionNamespaces';
import { Expandable } from '../common/Expandable';
import {
  isResourceListLoading,
  readableItems,
  ResourceErrorNotice,
  scopedList,
} from '../common/ResourceState';
import { list } from '../map/resources';
import type { Klusterlet } from '../resources';
import { ownedBy } from './Trace';

export function agentComponents(item: Klusterlet) {
  const spec = item.jsonData.spec ?? {};
  const config = spec.agentConfiguration;
  const shared = config?.bindConfiguration;
  const name = item.metadata.name;
  if (['Singleton', 'SingletonHosted'].includes(item.deployMode))
    return [
      {
        deployment: name + '-agent',
        container: 'klusterlet-agent',
        image: spec.imagePullSpec,
        bind: shared,
      },
    ];
  return [
    {
      deployment: name + '-registration-agent',
      container: 'registration-controller',
      image: spec.registrationImagePullSpec,
      bind: config?.registrationAgentConfiguration?.bindConfiguration ?? shared,
    },
    {
      deployment: name + '-work-agent',
      container: 'klusterlet-manifestwork-agent',
      image: spec.workImagePullSpec,
      bind: config?.workAgentConfiguration?.bindConfiguration ?? shared,
    },
  ];
}

export function agentContainers(
  item: Klusterlet,
  deployments: KubeObject[],
  replicas: KubeObject[],
  pods: KubeObject[]
) {
  return agentComponents(item).flatMap(component => {
    const deployment = deployments.find(
      d =>
        d.cluster === item.cluster &&
        d.metadata.namespace === item.agentNamespace &&
        d.metadata.name === component.deployment
    );
    if (!deployment) return [];
    const parents = replicas.filter(r => ownedBy(r, deployment));
    return pods
      .filter(p => parents.some(r => ownedBy(p, r)))
      .map(pod => {
        const container = list(pod.jsonData.spec?.containers).find(
          c => c.name === component.container
        );
        const status = list(pod.jsonData.status?.containerStatuses).find(
          c => c.name === component.container
        );
        return {
          component,
          pod,
          configured: container?.image,
          image: status?.image,
          ready: status?.ready,
          mismatch: !!component.image && !!container && container.image !== component.image,
          resources: container?.resources,
        };
      });
  });
}

function RunningAgents({ item }: { item: Klusterlet }) {
  const { t } = useTranslation();
  const scope = { clusters: [item.cluster], namespace: item.agentNamespace };
  const { Deployment, ReplicaSet, Pod } = K8s.ResourceClasses;
  const deployments = scopedList(Deployment.useList(scope), item.cluster);
  const replicas = scopedList(ReplicaSet.useList(scope), item.cluster);
  const pods = scopedList(Pod.useList(scope), item.cluster);
  const results = { Deployment: deployments, ReplicaSet: replicas, Pod: pods };
  const rows = agentContainers(
    item,
    readableItems(deployments),
    readableItems(replicas),
    readableItems(pods)
  );
  const loading = Object.values(results).some(isResourceListLoading);
  const errors = Object.entries(results).filter(([, result]) => result.error);
  return (
    <>
      {errors.map(([resource, r]) => (
        <ResourceErrorNotice key={resource} resource={resource} error={r.error} />
      ))}
      <SimpleTable
        data={rows}
        emptyMessage={
          errors.length
            ? t('Results are incomplete.')
            : loading
            ? t('Loading…')
            : t('No matching agent Pods.')
        }
        columns={[
          { label: 'Pod', getter: r => <Link kubeObject={r.pod}>{r.pod.metadata.name}</Link> },
          { label: t('Component'), getter: r => r.component.container },
          {
            label: t('Pod image'),
            getter: r => (
              <>
                {r.configured || '-'}{' '}
                {r.mismatch && <strong>{t('Differs from Klusterlet')}</strong>}
              </>
            ),
          },
          {
            label: t('Container resources'),
            getter: r => <code>{JSON.stringify(r.resources ?? {})}</code>,
          },
          {
            label: t('Scheduling'),
            getter: r =>
              [
                r.pod.jsonData.spec?.priorityClassName,
                r.pod.jsonData.spec?.priority,
                ...list(r.pod.jsonData.status?.conditions)
                  .filter(c => c.type === 'PodScheduled' && c.status !== 'True')
                  .map(c => c.reason + ' · ' + c.message),
              ]
                .filter(v => v !== null && v !== undefined)
                .join(' · ') || '-',
          },
          { label: t('Reported image'), getter: r => r.image || '-' },
          {
            label: t('Ready'),
            getter: r => (r.ready === undefined ? t('Unknown') : r.ready ? t('Yes') : t('No')),
          },
        ]}
      />
    </>
  );
}

export function serverOrigins(servers: unknown) {
  return list(servers).flatMap(server => {
    try {
      const url = new URL(server.url);
      return ['http:', 'https:'].includes(url.protocol) ? [url.origin] : [];
    } catch {
      return [];
    }
  });
}

export function AgentSettings({ item }: { item: Klusterlet }) {
  const { t } = useTranslation();
  return (
    <Expandable title={t('Agent configuration and images')}>
      <Configuration item={item} />
    </Expandable>
  );
}
function Configuration({ item }: { item: Klusterlet }) {
  const { t } = useTranslation();
  const spec = item.jsonData.spec ?? {};
  const work = spec.workConfiguration;
  const alias = spec.hubApiServerHostAlias;
  const reg = spec.registrationConfiguration;
  const irsa = reg?.registrationDriver?.awsIrsa;
  const addOn = reg?.addOnKubeClientRegistrationDriver;
  return (
    <>
      <p>
        {t('External API servers')} · {serverOrigins(spec.externalServerURLs).join(', ') || '-'}
      </p>
      <p>
        registration · QPS / burst · {reg?.kubeAPIQPS ?? '-'} / {reg?.kubeAPIBurst ?? '-'}
      </p>
      <p>
        work · QPS / burst · {work?.kubeAPIQPS ?? '-'} / {work?.kubeAPIBurst ?? '-'} · Hub ·{' '}
        {work?.hubKubeAPIQPS ?? '-'} / {work?.hubKubeAPIBurst ?? '-'}
      </p>
      <p>
        priorityClassName · {spec.priorityClassName || '-'} · resourceRequirement ·{' '}
        <code>{JSON.stringify(spec.resourceRequirement ?? {})}</code>
      </p>
      {addOn && (
        <p>
          addOnKubeClientRegistrationDriver · {addOn.authType} ·{' '}
          {addOn.token?.expirationSeconds ?? '-'} s
        </p>
      )}
      {irsa && (
        <p>
          AWS IRSA · Hub {irsa.hubClusterArn} · {irsa.managedClusterArn} ·{' '}
          {String(irsa.credentialSource ?? '-')}
        </p>
      )}
      {alias && (
        <p>
          {t('Hub host alias')} · {alias.hostname} · {alias.ip}
        </p>
      )}
      <p>
        {t('Status sync interval')} · {work?.statusSyncInterval || t('Default')} ·{' '}
        {t('Eviction grace period')} ·{' '}
        {work?.appliedManifestWorkEvictionGracePeriod || t('Default')}
      </p>
      <SimpleTable
        data={agentComponents(item)}
        columns={[
          { label: 'Deployment', datum: 'deployment' },
          { label: t('Requested image'), getter: r => r.image || t('Default') },
          { label: 'hostNetwork', getter: r => (r.bind?.hostNetwork ? t('Yes') : t('No')) },
          { label: t('Health probe port'), getter: r => r.bind?.healthProbePort ?? t('Default') },
          {
            label: t('Metrics port'),
            getter: r =>
              r.bind?.metricsPort === undefined
                ? t('Default')
                : r.bind.metricsPort <= 0
                ? t('Disabled')
                : r.bind.metricsPort,
          },
        ]}
      />
      <Expandable title={t('Running agents') + ' · ' + item.agentNamespace}>
        <AgentWatch item={item} />
      </Expandable>
    </>
  );
}
function AgentWatch({ item }: { item: Klusterlet }) {
  const { t } = useTranslation();
  return connectionAllowsNamespace(item.cluster, item.agentNamespace) ? (
    <RunningAgents item={item} />
  ) : (
    <p>{t('Outside allowed namespaces')}</p>
  );
}
