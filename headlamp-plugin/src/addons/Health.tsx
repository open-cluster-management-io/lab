import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { useHeadlampClustersForSpoke } from '../clusters/headlampClustersForSpoke';
import { namespaceAllowed } from '../common/namespaces';
import { ResourceErrorNotice } from '../common/ResourceState';
import StatusLabel from '../common/StatusLabel';
import { useNow } from '../common/useNow';
import { addonGroup, list } from '../map/resources';
import type { ManagedClusterAddOn } from '../resources';
import { installNamespace } from './configuration';

/** The cluster that runs the add-on agent, or '' when a Hosted install does not name one. */
export function addOnAgentCluster(item: ManagedClusterAddOn) {
  const { annotations, namespace } = item.metadata;
  return (
    annotations?.[addonGroup + '/hosting-cluster-name'] ||
    (annotations?.[addonGroup + '/install-mode'] === 'Hosted' ? '' : namespace)
  );
}

export function leaseTarget(item: ManagedClusterAddOn) {
  const { name } = item.metadata;
  const status = item.jsonData.status;
  if ((status?.healthCheck?.mode || 'Lease') !== 'Lease') return;
  const cluster = addOnAgentCluster(item);
  if (!cluster) return;
  return {
    cluster,
    namespace: installNamespace(item) || 'open-cluster-management-agent-addon',
    name,
  };
}

function Heartbeat({
  connection,
  namespace,
  name,
}: {
  connection: string;
  namespace: string;
  name: string;
}) {
  const { t } = useTranslation();
  const [lease, error] = K8s.ResourceClasses.Lease.useGet(name, namespace, { cluster: connection });
  const renewal = lease?.jsonData.spec?.renewTime;
  const now = useNow(!!renewal && !error);
  if (error) return <ResourceErrorNotice error={error} resource="Lease" />;
  if (!lease) return <>{t('Loading…')}</>;
  if (!renewal || !Number.isFinite(Date.parse(renewal))) return <>{t('Unknown')}</>;
  // The add-on lease controller allows five 60-second intervals, independently of the managed cluster lease.
  const late = now - Date.parse(renewal) >= 300000;
  return (
    <StatusLabel status={late ? 'warning' : 'success'}>
      {renewal} · {late ? t('Lease expired') : t('Current')}
    </StatusLabel>
  );
}

function LeaseReport({
  hub,
  target,
}: {
  hub: string;
  target: NonNullable<ReturnType<typeof leaseTarget>>;
}) {
  const { t } = useTranslation();
  const connections = useHeadlampClustersForSpoke(hub, target.cluster);
  return (
    <>
      <p>
        {t('Last heartbeat')} · {target.cluster} / {target.namespace} / {target.name}
      </p>
      {!connections.length && <p>{t('No verified spoke connection.')}</p>}
      {connections.map(({ name }) => {
        const allowed = K8s.cluster.getAllowedNamespaces(name);
        return (
          <div key={name}>
            {name} ·{' '}
            {namespaceAllowed(allowed, target.namespace) ? (
              <Heartbeat connection={name} namespace={target.namespace} name={target.name} />
            ) : (
              t('Outside allowed namespaces')
            )}
          </div>
        );
      })}
    </>
  );
}

export function AddOnHealth({ item }: { item: ManagedClusterAddOn }) {
  const { t } = useTranslation();
  const status = item.jsonData.status;
  const mode = status?.healthCheck?.mode || 'Lease';
  const target = leaseTarget(item);
  const registrations = list(status?.registrations);
  return (
    <>
      <p>
        {t('Health check')} · {mode}
      </p>
      {target ? (
        <LeaseReport hub={item.cluster} target={target} />
      ) : (
        mode === 'Customized' && <p>{t('The add-on manager reports health directly.')}</p>
      )}
      <p>
        {t('Registration method')} ·{' '}
        {registrations
          .map(r =>
            [r.type, r.kubeClient?.driver || r.customSigner?.signerName].filter(Boolean).join(' / ')
          )
          .join(', ') || t('Unknown')}
      </p>
      {list(status?.configReferences).map((r, i) => (
        <p key={i}>
          {[r.resource, r.group].filter(Boolean).join('.')} ·{' '}
          {t('Observed configuration generation')} · {r.lastObservedGeneration ?? t('Unknown')}
        </p>
      ))}
    </>
  );
}
