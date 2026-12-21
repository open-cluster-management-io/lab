import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Expandable } from '../common/Expandable';
import ManagedClusterLink from '../common/ManagedClusterLink';
import { namespaceAllowed } from '../common/namespaces';
import {
  isResourceListLoading,
  readableItems,
  ResourceErrorNotice,
  ResourceListState,
  scopedList,
} from '../common/ResourceState';
import { WorkTrace } from '../managed/Trace';
import { workState } from '../manifestwork/status';
import { addonGroup, clusterSetContains, hostingClusterClaim } from '../map/resources';
import {
  ClusterManagementAddOn,
  ManagedCluster,
  ManagedClusterAddOn,
  ManagedClusterSet,
  ManifestWork,
} from '../resources';

export function discoveryMode(definition: ClusterManagementAddOn) {
  return (
    definition.jsonData.spec?.hostedModeAutoDiscovery?.mode ??
    definition.metadata.annotations?.[addonGroup + '/hosted-mode-auto-discovery'] ??
    'Disable'
  );
}

export function hostingWorks(item: ManagedClusterAddOn, host: string, works: ManifestWork[]) {
  return works.filter(w => {
    const { namespace, labels } = w.metadata;
    return (
      w.cluster === item.cluster &&
      namespace === host &&
      labels?.['open-cluster-management.io/addon-name'] === item.metadata.name &&
      (labels?.['open-cluster-management.io/addon-namespace'] || namespace) ===
        item.metadata.namespace
    );
  });
}

/** The Works that deploy this installation's agent on its host. */
export function useHostingWorks(item: ManagedClusterAddOn, host?: string) {
  const result = scopedList(
    ManifestWork.useList({
      clusters: host ? [item.cluster] : [],
      namespace: host,
      labelSelector: 'open-cluster-management.io/addon-name=' + item.metadata.name,
    }),
    host ? item.cluster : undefined
  );
  return {
    ...result,
    items: result.items ? hostingWorks(item, host, readableItems(result)) : null,
  };
}

function HostedWorks({ item, host }: { item: ManagedClusterAddOn; host: string }) {
  const { t } = useTranslation();
  const result = useHostingWorks(item, host);
  return (
    <ResourceListState result={result} resource="ManifestWork" empty={t('No hosting Work found.')}>
      {works =>
        works.map(w => (
          <div key={w.metadata.uid}>
            <Link kubeObject={w}>
              {host}/{w.metadata.name}
            </Link>{' '}
            · {t(workState(w.jsonData))}
            <Expandable title={t('Trace to spoke')}>
              <WorkTrace item={w} />
            </Expandable>
          </div>
        ))
      }
    </ResourceListState>
  );
}

function HostClaim({ item, host }: { item: ManagedClusterAddOn; host?: string }) {
  const { t } = useTranslation();
  const hub = item.cluster;
  const members = scopedList(ManagedCluster.useList({ clusters: [hub] }), hub);
  const sets = scopedList(ManagedClusterSet.useList({ clusters: [hub] }), hub);
  const member = (name: string) =>
    readableItems(members).find(
      m => m.cluster === hub && m.metadata.name === name && !m.metadata.deletionTimestamp
    );
  const target = member(item.metadata.namespace);
  const claim = hostingClusterClaim(target?.clusterClaims);
  const candidate = claim && member(claim);
  const shared =
    candidate &&
    readableItems(sets).filter(
      s =>
        s.cluster === hub &&
        !s.metadata.deletionTimestamp &&
        !['default', 'global'].includes(s.metadata.name) &&
        clusterSetContains(s.jsonData, target.jsonData) &&
        clusterSetContains(s.jsonData, candidate.jsonData)
    );
  if (members.error) return <ResourceErrorNotice resource="ManagedCluster" error={members.error} />;
  if (isResourceListLoading(members) || members.isFetching) return <p>{t('Loading…')}</p>;
  return (
    <>
      <p>
        {t('Reported hosting cluster')} · {claim || t('Unknown')}
        {host && claim && host !== claim && <> · {t('Host differs from claim')}</>}
        {claim && !candidate && <> · {t('No active managed cluster for this claim.')}</>}
      </p>
      {candidate &&
        (sets.error ? (
          <ResourceErrorNotice resource="ManagedClusterSet" error={sets.error} />
        ) : (
          <p>
            {t('Shared sets for auto-discovery')} ·{' '}
            {isResourceListLoading(sets) || sets.isFetching
              ? t('Loading…')
              : shared.map(s => s.metadata.name).join(', ') || t('None')}
          </p>
        ))}
    </>
  );
}

export function Hosting({
  item,
  definition,
}: {
  item: ManagedClusterAddOn;
  definition?: ClusterManagementAddOn;
}) {
  const { t } = useTranslation();
  const annotations = item.metadata.annotations ?? {};
  const host = annotations[addonGroup + '/hosting-cluster-name'];
  const requested = annotations[addonGroup + '/install-mode'] === 'Hosted';
  const discovered =
    annotations[addonGroup + '/hosting-cluster-name-managed-by'] === 'auto-discovery';
  if (!host && !requested) return null;
  const allowed = K8s.cluster.getAllowedNamespaces(item.cluster);
  return (
    <>
      <p>
        {t('Hosting cluster')} ·{' '}
        {host ? <ManagedClusterLink hub={item.cluster} name={host} /> : t('Host unresolved')}
        {host && <> · {discovered ? t('Auto-discovered') : t('Explicit host')}</>}
      </p>
      {definition && (
        <p>
          {t('Hosted mode auto-discovery')} · {discoveryMode(definition)}
        </p>
      )}
      <Expandable title={t('Hosting diagnostics')}>
        <HostClaim item={item} host={host} />
        {host &&
          (namespaceAllowed(allowed, host) ? (
            <HostedWorks item={item} host={host} />
          ) : (
            t('Outside allowed namespaces')
          ))}
      </Expandable>
    </>
  );
}
