import { ApiProxy, K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Button } from '@mui/material';
import { useState } from 'react';
import { Expandable } from '../common/Expandable';
import ManagedClusterLink from '../common/ManagedClusterLink';
import { ResourceErrorNotice, scopedList } from '../common/ResourceState';
import { gateEnabled } from '../common/useHubManager';
import { list } from '../map/resources';
import { ServiceBackends } from '../overview/ClusterProxy';
import { MutatingWebhooks, ValidatingWebhooks } from '../resources';
import { ClusterManager, ClusterProfile } from '../resources';
import {
  clusterLabel,
  isClusterProfileOrigin,
  isOCMManagedProfile,
  originMatchesProfile,
} from './clusterProfile';

function ConnectionStatus({ cluster }: { cluster: string }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  async function check() {
    setBusy(true);
    try {
      const result = await ApiProxy.clusterRequest('/version', {
        cluster,
        autoLogoutOnAuthError: false,
      });
      setStatus(result.gitVersion || t('Connected'));
    } catch (error) {
      setStatus(
        [t('Unavailable'), (error as { status?: number }).status].filter(Boolean).join(' · ')
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button size="small" onClick={check} disabled={busy}>
        {t('Check connection')}
      </Button>{' '}
      {status}
    </>
  );
}

export function ProfileDetails({ item }: { item: ClusterProfile }) {
  const { t } = useTranslation();
  const configured = K8s.useClustersConf();
  const connections = Object.values(configured ?? {}).filter(c => {
    const origin = c.meta_data?.discoveryOrigin;
    return isClusterProfileOrigin(origin, item.cluster) && originMatchesProfile(origin, item);
  });
  const managed = isOCMManagedProfile(item.metadata.labels) && item.metadata.labels?.[clusterLabel];
  return (
    <>
      {managed && (
        <p>
          {t('Managed Cluster')} · <ManagedClusterLink hub={item.cluster} name={managed} />
        </p>
      )}
      <SimpleTable
        data={connections}
        emptyMessage={t('No matching Headlamp connection.')}
        columns={[
          {
            label: t('Connection'),
            getter: c => (
              <Link routeName="cluster" params={{ cluster: c.name }}>
                {c.name}
              </Link>
            ),
          },
          { label: t('Provider'), getter: c => c.meta_data?.discoveryOrigin?.entryKey || '-' },
          { label: t('Status'), getter: c => <ConnectionStatus key={c.name} cluster={c.name} /> },
        ]}
      />
    </>
  );
}

export function hubSettings(spec: Record<string, any> = {}) {
  const registration = spec.registrationConfiguration;
  const enabled = (feature: string) =>
    list(registration?.featureGates).some(g => g.feature === feature && g.mode === 'Enable');
  const drivers = list(registration?.registrationDrivers);
  return {
    work: spec.workConfiguration?.workDriver || 'kube',
    drivers: (drivers.length ? drivers : [{ authType: 'csr' }]).map(d => ({
      type: d.authType,
      identities: list<string>(d[d.authType]?.autoApprovedIdentities),
    })),
    users: list<string>(registration?.autoApproveUsers),
    approval: enabled('ManagedClusterAutoApproval'),
    importer: enabled('ClusterImporter'),
    renderers: list<string>(registration?.importerConfiguration?.renderers),
  };
}

export function ManagerDetails({ item }: { item: ClusterManager }) {
  const { t } = useTranslation();
  const { metadata, status, spec } = item.jsonData;
  const settings = hubSettings(spec);
  const state = (enabled: boolean) => (enabled ? t('Enabled') : t('Disabled'));
  const deployments = list(status?.generations).filter(
    r => r.resource === 'deployments' && r.group === 'apps'
  );
  return (
    <>
      <p>
        {t('Observed generation')} · {status?.observedGeneration ?? '-'} /{' '}
        {metadata.generation ?? '-'}
      </p>
      <h4>{t('Registration and delivery')}</h4>
      <p>
        {t('Work driver')} · {settings.work}
      </p>
      <p>
        ManagedClusterAutoApproval · {state(settings.approval)} · {t('Configured users')} ·{' '}
        {settings.users.join(', ') || '-'}
      </p>
      <SimpleTable
        data={settings.drivers}
        columns={[
          { label: t('Registration driver'), datum: 'type' },
          {
            label: t('Configured auto-approval identities'),
            getter: r => r.identities.join(', ') || '-',
          },
        ]}
      />
      <p>
        ClusterImporter · {state(settings.importer)} · {t('Import renderers')} ·{' '}
        {settings.renderers.join(', ') || t('Default')}
      </p>
      <SimpleTable
        data={Object.entries(spec ?? {}).filter(([k]) => k.endsWith('ImagePullSpec'))}
        columns={[
          { label: t('Component'), getter: r => r[0].replace('ImagePullSpec', '') },
          { label: t('Image'), getter: r => String(r[1]) },
        ]}
      />
      <Expandable title={t('Webhook backends')}>
        <WebhookServices hub={item.cluster} />
      </Expandable>
      {(['workConfiguration', 'registrationConfiguration', 'placementConfiguration'] as const).map(
        component => {
          const features = {
            workConfiguration: ['ManifestWorkReplicaSet', 'CleanUpCompletedManifestWork'],
            registrationConfiguration: ['ResourceCleanup', 'ManagedClusterAutoApproval'],
            placementConfiguration: [
              'PlacementDebugServer',
              'SIGPlacementDecision',
              'PlacementDecisionScoreStatus',
            ],
          }[component];
          return (
            <div key={component}>
              {component} ·{' '}
              {features
                .map(feature => {
                  const explicit = list(spec?.[component]?.featureGates).some(
                    f => f.feature === feature
                  );
                  const enabled = gateEnabled(item, component, feature);
                  return (
                    feature +
                    ' ' +
                    (enabled === undefined
                      ? t('Unknown')
                      : enabled
                      ? t('Enabled')
                      : t('Disabled')) +
                    ' (' +
                    (explicit ? t('Configured') : t('Default')) +
                    ')'
                  );
                })
                .join(', ')}
            </div>
          );
        }
      )}
      {!!deployments.length && <Components hub={item.cluster} deployments={deployments} />}
      <SimpleTable
        data={item.featureGates}
        columns={[
          { label: t('Component'), datum: 'component' },
          { label: t('Feature'), datum: 'feature' },
          { label: t('Mode'), datum: 'mode' },
        ]}
      />
    </>
  );
}

function Components({ hub, deployments }: { hub: string; deployments: Record<string, any>[] }) {
  const { t } = useTranslation();
  const items = scopedList(
    K8s.ResourceClasses.Deployment.useList({
      clusters: [hub],
      namespace: [...new Set<string>(deployments.map(d => d.namespace))],
    }),
    hub
  );
  return (
    <>
      {items.error && <ResourceErrorNotice resource="Deployment" error={items.error} />}
      <SimpleTable
        data={deployments.map(d => ({
          d,
          item: items.items?.find(
            i => i.metadata.name === d.name && i.metadata.namespace === d.namespace
          ),
        }))}
        columns={[
          {
            label: 'Deployment',
            getter: ({ item, d }) =>
              item ? (
                <Link kubeObject={item}>
                  {d.namespace}/{d.name}
                </Link>
              ) : (
                d.namespace + '/' + d.name
              ),
          },
          {
            label: t('Available'),
            getter: ({ item }) =>
              item
                ? (item.jsonData.status?.availableReplicas ?? 0) +
                  ' / ' +
                  (item.jsonData.spec?.replicas ?? 1)
                : '-',
          },
          {
            label: t('Updated'),
            getter: ({ item }) => item?.jsonData.status?.updatedReplicas ?? '-',
          },
          {
            label: t('Observed generation'),
            getter: ({ item, d }) =>
              (item?.jsonData.status?.observedGeneration ?? '-') + ' / ' + d.lastGeneration,
          },
          {
            label: t('Deployment feature flags'),
            getter: ({ item }) =>
              list(item?.jsonData.spec?.template?.spec?.containers)
                .flatMap(c =>
                  list<string>(c.args).filter(arg => arg.startsWith('--feature-gates='))
                )
                .join(' · ') || '-',
          },
          {
            label: t('Image'),
            getter: ({ item }) =>
              list(item?.jsonData.spec?.template?.spec?.containers)
                .map(c => c.image)
                .join(', ') || '-',
          },
        ]}
      />
    </>
  );
}

function WebhookServices({ hub }: { hub: string }) {
  const { t } = useTranslation();
  const validating = scopedList(ValidatingWebhooks.useList({ clusters: [hub] }));
  const mutating = scopedList(MutatingWebhooks.useList({ clusters: [hub] }));
  const services = new Map<string, Record<string, any>>();
  for (const result of [validating, mutating])
    if (!result.error)
      for (const entry of result.items ?? [])
        for (const w of list(entry.jsonData.webhooks)) {
          const s = w.clientConfig?.service;
          if (
            s &&
            list(w.rules).some(rule =>
              list<string>(rule.apiGroups).some(g => g.endsWith('open-cluster-management.io'))
            )
          )
            services.set([s.namespace, s.name, s.port].join('/'), s);
        }
  return (
    <>
      {[validating, mutating].map(
        (r, i) => r.error && <ResourceErrorNotice key={i} resource="Webhook" error={r.error} />
      )}
      {!services.size && t('No visible webhook services')}
      {[...services].map(([k, s]) => (
        <WebhookBackend key={k} hub={hub} refService={s} />
      ))}
    </>
  );
}
function WebhookBackend({ hub, refService: s }: { hub: string; refService: Record<string, any> }) {
  const { t } = useTranslation();
  const [service, error] = K8s.ResourceClasses.Service.useGet(s.name, s.namespace, {
    cluster: hub,
  });
  const ports = list(service?.jsonData.spec?.ports).filter(p => p.port === (s.port ?? 443));
  return (
    <div>
      {s.namespace}/{s.name} · {s.port ?? 443}
      {error ? (
        <ResourceErrorNotice resource="Service" error={error} />
      ) : !service ? (
        t('Loading…')
      ) : !ports.length ? (
        t('Port mismatch')
      ) : (
        <ServiceBackends hub={hub} namespace={s.namespace} name={s.name} ports={ports} />
      )}
    </div>
  );
}
