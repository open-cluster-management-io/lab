import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import {
  ConditionsTable,
  Link,
  NameValueTable,
  ResourceTable,
  SectionBox,
} from '@kinvolk/headlamp-plugin/lib/components/common';
import { Stack, Typography } from '@mui/material';
import { claimSourceEnabled, customClaimLimit } from '../clusters/claims';
import { customResourceNameColumn } from '../common/CustomResourceLink';
import { Expandable } from '../common/Expandable';
import { useResourceRows } from '../common/OCMResourceList';
import { ResourceListState, scopedList } from '../common/ResourceState';
import { ConditionStatusLabel } from '../common/StatusLabel';
import { getConditionStatus, useOCMPageConnections } from '../helpers';
import { isHostedMode, list } from '../map/resources';
import {
  AppliedManifestWork,
  ClusterClaim,
  ClusterProperty,
  CoreEvent,
  Klusterlet,
} from '../resources';
import AgentPods from './AgentPods';
import { AgentSettings } from './AgentSettings';

function bootstrapSettings(klusterlet: Klusterlet) {
  const registration = klusterlet.jsonData.spec?.registrationConfiguration;
  const config = registration?.bootstrapKubeConfigs;
  const local = config?.type === 'LocalSecrets' ? config.localSecretsConfig : undefined;
  const enabled = list(registration?.featureGates).some(
    f => f.feature === 'MultipleHubs' && f.mode === 'Enable'
  );
  const names = list(local?.kubeConfigSecrets)
    .map(s => s.name)
    .filter(Boolean);
  return {
    enabled,
    names,
    timeout: local?.hubConnectionTimeoutSeconds ?? 600,
    driver: registration?.registrationDriver?.authType || 'csr',
    expires: registration?.clientCertExpirationSeconds,
  };
}

// Neither conditions nor Events have a dedicated type for a hub switch, so match their wording.
function mentionsHubFailover(parts: unknown[]) {
  return /hub|failover|bootstrap/i.test(parts.join(' '));
}

function Bootstrap({ item }: { item: Klusterlet }) {
  const { t } = useTranslation();
  const { enabled, names, timeout, driver, expires } = bootstrapSettings(item);
  const hubConditions = list(item.jsonData.status?.conditions).filter(c =>
    mentionsHubFailover([c.type, c.reason, c.message])
  );
  return (
    <>
      <p>
        {t('Registration method')} · {driver}
        {driver === 'csr' &&
          !!expires &&
          ' · ' + t('Requested certificate lifetime') + ' ' + expires + 's'}
      </p>
      <p>MultipleHubs · {enabled ? t('Enabled') : t('Disabled')}</p>
      {enabled && (
        <div>
          <Expandable title={t('Reported hub connection events')}>
            <HubConnectionEvents item={item} />
          </Expandable>
          {hubConditions.map(c => (
            <p key={c.type}>
              {c.lastTransitionTime} · {c.reason} · {c.message}
            </p>
          ))}
          {!hubConditions.length && ' · ' + t('Unknown')}
        </div>
      )}
      {enabled && names.length < 2 && (
        <p>{t('Fewer than two bootstrap connections are configured.')}</p>
      )}
      {!!names.length && (
        <>
          <p>
            {t('Bootstrap priority')} · {item.agentNamespace}
          </p>
          <ol>
            {names.map((name, i) => (
              <li key={i}>{name}</li>
            ))}
          </ol>
          {enabled ? (
            <p>
              {t('Hub connection timeout')} · {timeout}s ·{' '}
              {t(
                'The agent retries registration after a timeout or when the hub revokes acceptance.'
              )}
            </p>
          ) : (
            <p>{t('MultipleHubs is disabled. The configured order is inactive.')}</p>
          )}
        </>
      )}
    </>
  );
}

function KlusterletInfo({ klusterlet }: { klusterlet: Klusterlet }) {
  const { t } = useTranslation();
  const { label } = useOCMPageConnections();
  const spec = klusterlet.jsonData.spec;
  const option = spec?.deployOption;
  const hosted = isHostedMode(klusterlet.deployMode);
  const claimConfig = spec?.registrationConfiguration?.clusterClaimConfiguration;
  const gates = (config: Record<string, any>) =>
    list(config?.featureGates)
      .map(g => g.feature + ' · ' + (g.mode || 'Disable'))
      .join(', ') || t('Default');
  const available = getConditionStatus(klusterlet.jsonData.status?.conditions, 'Available');
  return (
    <div>
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600, mb: 1 }}>
        {label(klusterlet.cluster)} / {klusterlet.metadata.name}
      </Typography>
      <NameValueTable
        rows={[
          { name: t('Cluster Name'), value: klusterlet.clusterName || '-' },
          { name: t('Deploy Mode'), value: klusterlet.deployMode },
          ...(hosted
            ? [
                {
                  name: t('Hosting cluster'),
                  value: option?.hosted?.managementClusterName || t('Unknown'),
                },
                { name: t('Agent connection'), value: label(klusterlet.cluster) },
              ]
            : []),
          { name: t('Report hosting cluster'), value: option?.reportHostingCluster || 'Disable' },
          { name: t('Registration feature gates'), value: gates(spec?.registrationConfiguration) },
          { name: t('Work feature gates'), value: gates(spec?.workConfiguration) },
          {
            name: t('Custom claim limit'),
            value: String(customClaimLimit(claimConfig)),
          },
          ...(claimConfig?.maxCustomClusterClaims === 0
            ? [
                {
                  name: t('Configured claim limit'),
                  value: '0',
                },
              ]
            : []),
          {
            name: t('Claim sources'),
            value:
              ['ClusterClaim', 'ClusterProperty']
                .filter(kind => claimSourceEnabled(spec ?? {}, kind))
                .join(', ') || t('None'),
          },
          {
            name: t('Reserved claim suffixes'),
            value: claimConfig?.reservedClusterClaimSuffixes?.join(', ') || '-',
          },
          { name: t('Agent Namespace'), value: klusterlet.agentNamespace },
          {
            name: t('Status'),
            value: (
              <ConditionStatusLabel
                status={available?.status}
                whenTrue={t('Available')}
                whenFalse={t('Unavailable')}
              />
            ),
          },
        ]}
      />
      <Bootstrap item={klusterlet} />
      <AgentSettings item={klusterlet} />
      <ConditionsTable resource={klusterlet.jsonData} />
    </div>
  );
}

function Agents({ clusters }: { clusters: string[] }) {
  const { t } = useTranslation();
  const klusterlets = Klusterlet.useList({ clusters });
  return (
    <SectionBox title={t('Klusterlets')}>
      <ResourceListState
        result={klusterlets}
        resource={t('klusterlets')}
        empty={t('No klusterlets found.')}
      >
        {items => (
          <Stack spacing={3}>
            {items.map(klusterlet => (
              <KlusterletInfo
                key={JSON.stringify([klusterlet.cluster, klusterlet.metadata.name])}
                klusterlet={klusterlet}
              />
            ))}
          </Stack>
        )}
      </ResourceListState>
    </SectionBox>
  );
}
function Claims({
  clusters,
  resource,
}: {
  clusters: string[];
  resource: typeof ClusterClaim | typeof ClusterProperty;
}) {
  const property = resource.kind === 'ClusterProperty';
  const id = property ? 'ocm-clusterproperties' : 'ocm-clusterclaims';
  const { t } = useTranslation();
  const { clusterColumn } = useOCMPageConnections();
  const claims = resource.useList({ clusters });
  const claimRows = useResourceRows(claims.items);
  return (
    <SectionBox title={property ? t('Cluster Properties') : t('Cluster Claims')}>
      <ResourceListState
        result={{ ...claims, items: claimRows }}
        resource={property ? 'ClusterProperty' : t('cluster claims')}
        empty={property ? t('No cluster properties found.') : t('No cluster claims found.')}
      >
        {items => (
          <ResourceTable.default<typeof ClusterClaim>
            id={id}
            reflectInURL={id}
            data={items}
            columns={[
              customResourceNameColumn(t('Name'), resource),
              clusterColumn,
              {
                label: t('Value'),
                getValue: (claim: InstanceType<typeof ClusterClaim>) =>
                  claim.claimValue === '' ? '""' : claim.claimValue,
              },
            ]}
          />
        )}
      </ResourceListState>
    </SectionBox>
  );
}
function AppliedWorks({ clusters }: { clusters: string[] }) {
  const { t } = useTranslation();
  const { clusterColumn } = useOCMPageConnections();
  const appliedWorks = AppliedManifestWork.useList({ clusters });
  const workRows = useResourceRows(appliedWorks.items);
  return (
    <SectionBox title={t('Applied ManifestWorks')}>
      <ResourceListState
        result={{ ...appliedWorks, items: workRows }}
        resource={t('applied manifest works')}
        empty={t('No manifest works applied to this cluster.')}
      >
        {items => (
          <ResourceTable.default<typeof AppliedManifestWork>
            id="ocm-appliedmanifestworks"
            reflectInURL="ocm-appliedmanifestworks"
            data={items}
            columns={[
              {
                label: t('Name'),
                getValue: w => w.metadata.name,
                render: w => <Link kubeObject={w}>{w.metadata.name}</Link>,
              },
              {
                label: t('Eviction started'),
                getValue: w => w.jsonData.status?.evictionStartTime || '-',
              },
              clusterColumn,
              {
                label: t('Resources'),
                getValue: (work: InstanceType<typeof AppliedManifestWork>) =>
                  work.appliedResources.length.toString(),
              },
              'age',
            ]}
          />
        )}
      </ResourceListState>
    </SectionBox>
  );
}

export default function ManagedOverview() {
  const { t } = useTranslation();
  const selected = K8s.useSelectedClusters();
  const {
    clusters = selected,
    agents = clusters,
    applied = clusters,
    claims = clusters,
    properties = [],
    label,
  } = useOCMPageConnections();
  const remote = applied.filter(c => !agents.includes(c));
  return (
    <>
      {!!remote.length && (
        <p>
          {t('Klusterlet API unavailable here. Check the hosting connection for agent Pods.')}{' '}
          {remote.map(label).join(', ')}
        </p>
      )}
      {!!agents.length && <Agents clusters={agents} />}
      {!!claims.length && <Claims resource={ClusterClaim} clusters={claims} />}
      {!!properties.length && <Claims resource={ClusterProperty} clusters={properties} />}
      {!!applied.length && <AppliedWorks clusters={applied} />}
      {!!agents.length && <AgentPods clusters={agents} />}
    </>
  );
}

function HubConnectionEvents({ item }: { item: Klusterlet }) {
  const { t } = useTranslation();
  const events = scopedList(
    CoreEvent.useList({
      clusters: [item.cluster],
      fieldSelector: 'involvedObject.uid=' + item.metadata.uid,
    }),
    item.cluster
  );
  const matches = events.items?.filter(
    e =>
      e.jsonData.involvedObject?.uid === item.metadata.uid &&
      mentionsHubFailover([e.jsonData.reason, e.jsonData.message])
  );
  return (
    <ResourceListState
      result={{ ...events, items: matches ?? null }}
      resource="Event"
      empty={t('No report')}
    >
      {rows =>
        rows.map(e => (
          <p key={e.metadata.uid}>
            {e.jsonData.eventTime || e.jsonData.lastTimestamp || e.metadata.creationTimestamp} ·{' '}
            {e.jsonData.reason} · {e.jsonData.message}
          </p>
        ))
      }
    </ResourceListState>
  );
}
