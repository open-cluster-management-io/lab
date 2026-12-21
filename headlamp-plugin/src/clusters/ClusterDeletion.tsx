import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import { useEffect, useState } from 'react';
import { elapsedTime } from '../common/duration';
import { Expandable } from '../common/Expandable';
import { namespaceAllowed } from '../common/namespaces';
import { scopedList } from '../common/ResourceState';
import { ResourceListResult, ResourceListState } from '../common/ResourceState';
import { gateEnabled, useHubManager } from '../common/useHubManager';
import { useNow } from '../common/useNow';
import { getConditionStatus } from '../helpers';
import { list } from '../map/resources';
import { CollectionState, watchCollection } from '../map/watch';
import type { ManagedCluster, ManagedClusterAddOn, ManifestWork } from '../resources';

type Remaining = ManifestWork | ManagedClusterAddOn;

function cleanupPriority(item: { metadata: { annotations?: Record<string, string> } }) {
  const value = item.metadata.annotations?.['open-cluster-management.io/cleanup-priority'];
  return value && /^[+]?\d+$/.test(value) && Number(value) <= 100 ? Number(value) : 0;
}

function RemainingResources({
  kind,
  result,
  now,
}: {
  kind: string;
  result: ResourceListResult<Remaining>;
  now: number;
}) {
  const { t } = useTranslation();
  return (
    <>
      <strong>{kind}</strong>
      <ResourceListState result={result} resource={kind} empty={t('None')}>
        {items => (
          <SimpleTable
            data={[...items].sort((a, b) => cleanupPriority(a) - cleanupPriority(b))}
            columns={[
              {
                label: t('Name'),
                getter: item => <Link kubeObject={item}>{item.metadata.name}</Link>,
              },
              { label: 'cleanup-priority', getter: item => cleanupPriority(item) },
              {
                label: t('Deletion requested'),
                getter: item => item.metadata.deletionTimestamp || '-',
              },
              {
                label: t('Elapsed'),
                getter: item => elapsedTime(now - Date.parse(item.metadata.deletionTimestamp)),
              },
              {
                label: t('Finalizers'),
                getter: item => item.metadata.finalizers?.join(', ') || '-',
              },
            ]}
          />
        )}
      </ResourceListState>
    </>
  );
}

export function ClusterDeletion({
  cluster,
  works,
  addons,
}: {
  cluster: ManagedCluster;
  works: ResourceListResult<ManifestWork>;
  addons: ResourceListResult<ManagedClusterAddOn>;
}) {
  const { t } = useTranslation();
  const now = useNow();
  const manager = useHubManager(cluster.cluster);
  const refs = list(manager?.jsonData.status?.generations).filter(
    r => r.resource === 'deployments' && r.group === 'apps' && r.name && r.namespace
  );
  const cleanup = gateEnabled(manager, 'registrationConfiguration', 'ResourceCleanup');
  const since = cluster.metadata.deletionTimestamp;
  const condition = getConditionStatus(cluster.jsonData.status?.conditions, 'Deleting');
  return (
    <div>
      <Alert severity={condition?.reason === 'DeletingError' ? 'error' : 'info'}>
        <strong>{t('Cluster deletion')}</strong> · {since} · {t('Elapsed')} ·{' '}
        {elapsedTime(now - Date.parse(since))}
        <div>{[condition?.reason, condition?.message].filter(Boolean).join(' · ')}</div>
        <div>
          {t('Finalizers')} · {cluster.metadata.finalizers?.join(', ') || '-'}
        </div>
      </Alert>
      <p>
        ResourceCleanup ·{' '}
        {cleanup === undefined ? t('Unknown') : cleanup ? t('Enabled') : t('Disabled')}
      </p>
      {cleanup !== false && (
        <>
          <p>
            {t(
              'By default the hub removes ManagedClusterAddOns before ManifestWorks. The registration controller can override this order.'
            )}
          </p>
          <p>
            {t(
              'Within each resource type, lower cleanup priorities are processed first. Missing or invalid priorities count as zero.'
            )}
          </p>
        </>
      )}
      {cleanup !== false && (
        <Expandable title={t('Check controller cleanup order')}>
          {refs.length ? (
            <CleanupConfiguration cluster={cluster} deployments={refs} />
          ) : (
            t('Controller deployment not reported')
          )}
        </Expandable>
      )}
      <RemainingResources result={addons} kind="ManagedClusterAddOn" now={now} />
      <RemainingResources result={works} kind="ManifestWork" now={now} />
    </div>
  );
}

export function cleanupResources(args: string[]) {
  const overrides = args.flatMap((value, i) =>
    value === '--gc-resource-list'
      ? [args[i + 1] ?? '']
      : value.startsWith('--gc-resource-list=')
      ? [value.slice('--gc-resource-list='.length)]
      : []
  );
  return overrides.length
    ? overrides.flatMap(value => value.split(',')).filter(Boolean)
    : [
        'addon.open-cluster-management.io/v1beta1/managedclusteraddons',
        'work.open-cluster-management.io/v1/manifestworks',
      ];
}
function CleanupConfiguration({
  cluster,
  deployments,
}: {
  cluster: ManagedCluster;
  deployments: Record<string, any>[];
}) {
  const { t } = useTranslation();
  const hub = cluster.cluster;
  const result = scopedList(
    K8s.ResourceClasses.Deployment.useList({
      clusters: [hub],
      namespace: [...new Set<string>(deployments.map(d => d.namespace))],
    }),
    hub
  );
  const controllers = (result.items ?? [])
    .filter(item =>
      deployments.some(
        d => d.namespace === item.metadata.namespace && d.name === item.metadata.name
      )
    )
    .flatMap(item =>
      list(item.jsonData.spec?.template?.spec?.containers).filter(
        c =>
          /registration/.test(c.name) ||
          list<string>(c.args).some(arg => arg.startsWith('--gc-resource-list'))
      )
    );
  const allowed = K8s.cluster.getAllowedNamespaces(hub);
  if (
    result.error ||
    result.isFetching ||
    controllers.length !== 1 ||
    !namespaceAllowed(allowed, cluster.metadata.name)
  )
    return <p>{result.error?.message || t('Cleanup targets could not be verified')}</p>;
  const args = [...list<string>(controllers[0].command), ...list<string>(controllers[0].args)];
  const resources = JSON.stringify([...new Set(cleanupResources(args))]);
  return (
    <>
      <p>
        {args.some(arg => arg.startsWith('--gc-resource-list'))
          ? '--gc-resource-list'
          : t('Default cleanup order')}
      </p>
      <CleanupQueue
        key={JSON.stringify([hub, cluster.metadata.uid, resources])}
        hub={hub}
        namespace={cluster.metadata.name}
        resources={resources}
      />
    </>
  );
}
function CleanupQueue({
  hub,
  namespace,
  resources,
}: {
  hub: string;
  namespace: string;
  resources: string;
}) {
  const { t } = useTranslation();
  const now = useNow();
  const [states, setStates] = useState<Record<string, CollectionState>>({});
  useEffect(() => {
    const stops = (JSON.parse(resources) as string[]).map(gvr => {
      if (!/^(?:[a-z0-9][a-z0-9.-]*)?\/[a-z0-9]+\/[a-z0-9-]+$/.test(gvr)) return;
      const [group, version, resource] = gvr.split('/');
      return watchCollection(
        {
          cluster: hub,
          namespace,
          metadataOnly: true,
          type: {
            group,
            kind: resource,
            resource,
            apiVersion: group ? group + '/' + version : version,
            namespaced: true,
          },
        },
        state => setStates(previous => ({ ...previous, [gvr]: state }))
      );
    });
    return () => stops.forEach(stop => stop?.());
  }, [hub, namespace, resources]);
  const order: string[] = JSON.parse(resources);
  const first = order.find(
    key => !states[key]?.loaded || states[key]?.reconnecting || states[key].items.length
  );
  return (
    <ol>
      {order.map(key => {
        const state = states[key];
        const sorted = [...(state?.items ?? [])].sort(
          (a, b) => cleanupPriority(a) - cleanupPriority(b)
        );
        return (
          <li key={key}>
            {key} ·{' '}
            {state?.error ||
              state?.reconnecting ||
              (state?.loaded ? sorted.length : t('Not verified'))}
            {sorted.map(item => (
              <div key={item.metadata.uid}>
                {first === key &&
                  !state.reconnecting &&
                  cleanupPriority(item) === cleanupPriority(sorted[0]) && (
                    <strong>{t('First pending group')} · </strong>
                  )}
                {item.metadata.name} · {cleanupPriority(item)} · {t('Finalizers')} ·{' '}
                {list<string>(item.metadata.finalizers).join(', ') || '-'} · {t('Elapsed')} ·{' '}
                {elapsedTime(now - Date.parse(item.metadata.deletionTimestamp))}
              </div>
            ))}
          </li>
        );
      })}
    </ol>
  );
}
