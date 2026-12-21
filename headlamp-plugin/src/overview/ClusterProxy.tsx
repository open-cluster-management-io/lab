import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { installationHealth } from '../addons/configuration';
import { AddOnHealth } from '../addons/Health';
import AddOnLink from '../common/AddOnLink';
import ConnectionSections from '../common/ConnectionSections';
import { objectLink } from '../common/CustomResourceLink';
import { DeploymentReport } from '../common/DeploymentReport';
import { Expandable } from '../common/Expandable';
import ManagedClusterLink from '../common/ManagedClusterLink';
import { namespaceAllowed } from '../common/namespaces';
import {
  ResourceErrorNotice,
  ResourceListState,
  scopedList,
  withoutStaleItems,
} from '../common/ResourceState';
import { list } from '../map/resources';
import { EndpointSlice, ManagedClusterAddOn, ManagedProxyConfiguration } from '../resources';

export function proxyConditions(config: ManagedProxyConfiguration) {
  const { status } = config.jsonData;
  const generation = config.metadata.generation;
  const stale = !!generation && status?.lastObservedGeneration !== generation;
  const reported = list(status?.conditions);
  const types = new Set([
    'ProxyServerDeployed',
    'ProxyServerSecretSigned',
    'AgentServerSecretSigned',
    ...reported.map(c => c.type),
  ]);
  return [...types].map(type => {
    const c = reported.find(c => c.type === type);
    const current = !stale && (!c?.observedGeneration || c.observedGeneration === generation);
    return {
      type,
      state: (current && c?.status) || 'Unknown',
      reason: current ? [c?.reason, c?.message].filter(Boolean).join(' · ') : '',
      time: c?.lastTransitionTime,
    };
  });
}

function ProxyService({
  hub,
  namespace,
  name,
  expected,
}: {
  hub: string;
  namespace: string;
  name: string;
  expected?: number;
}) {
  const { t } = useTranslation();
  const [service, error] = K8s.ResourceClasses.Service.useGet(name, namespace, { cluster: hub });
  if (error) return <ResourceErrorNotice resource="Service" error={error} />;
  if (!service) return <p>{t('Loading…')}</p>;
  const data = service.jsonData;
  return (
    <>
      <p>
        <Link kubeObject={service}>
          {namespace}/{name}
        </Link>{' '}
        · {data.spec?.clusterIP || '-'} ·{' '}
        {list(data.spec?.ports)
          .map(p => p.port)
          .join(', ')}
        {expected !== undefined &&
          !list(data.spec?.ports).some(
            p => p.port === expected && (p.protocol || 'TCP') === 'TCP'
          ) && (
            <>
              {' '}
              · {t('Port mismatch')} · {expected}
            </>
          )}
        {data.spec?.type === 'LoadBalancer' && (
          <>
            {' '}
            ·{' '}
            {list(data.status?.loadBalancer?.ingress)
              .map(i => i.hostname || i.ip)
              .join(', ') || t('Pending')}
          </>
        )}
      </p>
      <ServiceBackends hub={hub} namespace={namespace} name={name} ports={list(data.spec?.ports)} />
    </>
  );
}

export function ServiceBackends({
  hub,
  namespace,
  name,
  ports,
}: {
  hub: string;
  namespace: string;
  name: string;
  ports: Record<string, any>[];
}) {
  const { t } = useTranslation();
  const result = scopedList(
    EndpointSlice.useList({
      clusters: [hub],
      namespace,
      labelSelector: 'kubernetes.io/service-name=' + name,
    }),
    hub
  );
  if (result.error) return <ResourceErrorNotice resource="EndpointSlice" error={result.error} />;
  if (!result.items) return <>{t('Loading…')}</>;
  const endpoints = result.items.flatMap(s => list(s.jsonData.endpoints));
  const ready = endpoints.filter(
    e => e.conditions?.ready === true && !e.conditions.terminating
  ).length;
  const terminating = endpoints.filter(e => e.conditions?.terminating).length;
  const unknown = endpoints.filter(
    e => typeof e.conditions?.ready !== 'boolean' && !e.conditions?.terminating
  ).length;
  const backendPorts = result.items.flatMap(s => list(s.jsonData.ports));
  return (
    <div>
      EndpointSlice · {t('Ready')} {ready}/{endpoints.length} · {t('Terminating')} {terminating} ·{' '}
      {t('Unknown')} {unknown}
      {ports.map(p => {
        const actual = [
          ...new Set(
            backendPorts
              .filter(
                b =>
                  (b.name || '') === (p.name || '') &&
                  (b.protocol || 'TCP') === (p.protocol || 'TCP')
              )
              .map(b => b.port)
          ),
        ];
        const target = p.targetPort ?? p.port;
        return (
          <p key={p.name || p.port}>
            {p.port} → {target} · {actual.join(', ') || t('Unresolved')}{' '}
            {typeof target === 'number' && actual.some(n => n !== target) && t('Mismatch')}
          </p>
        );
      })}
    </div>
  );
}

function ProxyDeployments({
  hub,
  namespace,
  services,
}: {
  hub: string;
  namespace: string;
  services: string[];
}) {
  const { t } = useTranslation();
  const scope = { clusters: [hub], namespace };
  const deps = scopedList(K8s.ResourceClasses.Deployment.useList(scope), hub);
  const svc = scopedList(K8s.ResourceClasses.Service.useList(scope), hub);
  if (deps.error || svc.error)
    return <ResourceErrorNotice resource="Deployment / Service" error={deps.error || svc.error} />;
  if (!svc.items || !deps.items) return <>{t('Loading…')}</>;
  const matches = deps.items.filter(d =>
    svc.items.some(s => {
      const labels = Object.entries(s.jsonData.spec?.selector ?? {});
      return (
        services.includes(s.metadata.name) &&
        labels.length &&
        labels.every(([k, v]) => d.jsonData.spec?.template?.metadata?.labels?.[k] === v)
      );
    })
  );
  return (
    <>
      {matches.map(m => (
        <DeploymentReport
          key={m.metadata.uid}
          cluster={hub}
          namespace={namespace}
          name={m.metadata.name}
        />
      ))}
      {!matches.length && t('No matching deployment')}
    </>
  );
}

function Server({ config }: { config: ManagedProxyConfiguration }) {
  const { t } = useTranslation();
  const { spec, status } = config.jsonData;
  const hub = config.cluster;
  const server = spec?.proxyServer;
  const entry = server?.entrypoint;
  const ns = server?.namespace || 'open-cluster-management-cluster-proxy';
  const allowed = K8s.cluster.getAllowedNamespaces(hub);
  const services = [server?.inClusterServiceName || 'proxy-entrypoint'];
  if (entry?.type === 'LoadBalancerService')
    services.push(entry.loadBalancerService?.name || 'proxy-agent-entrypoint');
  return (
    <>
      <h3>{objectLink(config)}</h3>
      <p>
        {t('Proxy server')} · {ns} · {t('Replicas')} {server?.replicas ?? '-'} · {server?.image}
      </p>
      <p>
        {t('Agent endpoint')} · {entry?.type || '-'} ·{' '}
        {entry?.hostname?.value || entry?.loadBalancerService?.name || services.at(-1)} ·{' '}
        {entry?.port ?? 8091}
      </p>
      <p>
        {t('Proxy agent')} · {t('Replicas')} {spec?.proxyAgent?.replicas ?? '-'} ·{' '}
        {spec?.proxyAgent?.image}
      </p>
      <Expandable title={t('Proxy services')}>
        {namespaceAllowed(allowed, ns)
          ? services.map(name => (
              <ProxyService
                key={name}
                hub={hub}
                namespace={ns}
                name={name}
                expected={
                  entry?.type !== 'Hostname' && name === services.at(-1)
                    ? entry?.port ?? 8091
                    : undefined
                }
              />
            ))
          : t('Outside allowed namespaces')}
      </Expandable>
      <Expandable title={t('Running proxy servers')}>
        {namespaceAllowed(allowed, ns) ? (
          <ProxyDeployments hub={hub} namespace={ns} services={services} />
        ) : (
          t('Outside allowed namespaces')
        )}
      </Expandable>
      <h4>
        {t('Deployment and certificate signing')} · {spec?.authentication?.signer?.type || '-'}
      </h4>
      {config.metadata.generation !== status?.lastObservedGeneration && (
        <p>{t('Waiting for the saved generation.')}</p>
      )}
      <SimpleTable
        data={proxyConditions(config)}
        columns={[
          { label: t('Condition'), datum: 'type' },
          { label: t('Status'), getter: r => t(r.state) },
          { label: t('Reason'), getter: r => r.reason || '-' },
          { label: t('Last transition'), getter: r => r.time || '-' },
        ]}
      />
    </>
  );
}

function ProxyHub({ hub }: { hub: string }) {
  const { t } = useTranslation();
  const configs = ManagedProxyConfiguration.useList({ clusters: [hub] });
  const agents = scopedList(
    ManagedClusterAddOn.useList({ clusters: [hub], fieldSelector: 'metadata.name=cluster-proxy' }),
    hub
  );
  const items = agents.items?.filter(a => a.metadata.name === 'cluster-proxy') ?? null;
  return (
    <>
      <ResourceListState
        result={withoutStaleItems(configs)}
        resource="ManagedProxyConfiguration"
        empty={t('No proxy configurations found.')}
      >
        {rows => rows.map(config => <Server key={config.metadata.uid} config={config} />)}
      </ResourceListState>
      <h3>
        {t('Proxy agents')} · <AddOnLink hub={hub} name="cluster-proxy" />
      </h3>
      <ResourceListState
        result={withoutStaleItems({ ...agents, items })}
        resource="ManagedClusterAddOn"
        empty={t('No proxy agents found.')}
      >
        {rows => (
          <SimpleTable
            data={rows}
            columns={[
              {
                label: t('Cluster'),
                getter: r => <ManagedClusterLink hub={hub} name={r.metadata.namespace} />,
              },
              { label: t('Install namespace'), getter: r => r.installNamespace },
              { label: t('Status'), getter: r => t(installationHealth(r.jsonData.status).state) },
              {
                label: t('Reason'),
                getter: r => {
                  const c = installationHealth(r.jsonData.status).reason;
                  return [c?.reason, c?.message].filter(Boolean).join(' · ') || '-';
                },
              },
              {
                label: t('Health check'),
                getter: r => (
                  <Expandable title={t('Details')}>
                    <AddOnHealth item={r} />
                  </Expandable>
                ),
              },
            ]}
          />
        )}
      </ResourceListState>
    </>
  );
}

export function ClusterProxy() {
  return (
    <ConnectionSections title="Cluster Proxy">{hub => <ProxyHub hub={hub} />}</ConnectionSections>
  );
}
