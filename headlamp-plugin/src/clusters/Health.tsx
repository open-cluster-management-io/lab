import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { ConditionsTable, Link, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { AsnParser } from '@peculiar/asn1-schema';
import { Certificate } from '@peculiar/asn1-x509';
import { useMemo } from 'react';
import { Expandable } from '../common/Expandable';
import { Expiry } from '../common/Expiry';
import { ResourceErrorNotice, ResourceListState } from '../common/ResourceState';
import StatusLabel from '../common/StatusLabel';
import { useNow } from '../common/useNow';
import { getConditionStatus } from '../helpers';
import { hostingClusterClaim, isHostedMode } from '../map/resources';
import { Klusterlet, ManagedCluster, RegistrationRequest } from '../resources';
import { clusterLabel } from './clusterProfile';
import { useHeadlampClustersForSpoke } from './headlampClustersForSpoke';

function clockCondition(cluster: ManagedCluster) {
  if (
    cluster.metadata.annotations?.[
      'registration.open-cluster-management.io/skip-clock-sync-check'
    ] === 'true'
  )
    return;
  return getConditionStatus(
    cluster.jsonData.status?.conditions,
    'ManagedClusterConditionClockSynced'
  );
}

export function clockDrift(cluster: ManagedCluster) {
  const clock = clockCondition(cluster);
  if (clock?.status === 'False') return clock;
}

export function certificateExpiry(certificate?: string) {
  if (!certificate) return;
  try {
    const pem = atob(certificate).match(
      /-----BEGIN CERTIFICATE-----([a-zA-Z0-9+/=\s]+)-----END CERTIFICATE-----/
    );
    if (!pem) return;
    const der = Uint8Array.from(atob(pem[1]), c => c.charCodeAt(0));
    return AsnParser.parse(der, Certificate)
      .tbsCertificate.validity.notAfter.getTime()
      .toISOString();
  } catch {
    return;
  }
}

function Certificates({ cluster }: { cluster: ManagedCluster }) {
  const { t } = useTranslation();
  const now = useNow();
  const result = RegistrationRequest.useList({
    clusters: [cluster.cluster],
    labelSelector:
      clusterLabel + '=' + cluster.metadata.name + ',!open-cluster-management.io/addon-name',
  });
  // Parsing a certificate is costly and the clock ticks far more often than the list changes.
  const expiries = useMemo(
    () =>
      new Map(
        (result.items ?? []).map(c => [
          c.metadata.uid,
          certificateExpiry(c.jsonData.status?.certificate),
        ])
      ),
    [result.items]
  );
  return (
    <ResourceListState
      resource="CertificateSigningRequest"
      result={result}
      empty={t('No retained certificate requests.')}
    >
      {items => (
        <>
          <p>
            {t(
              'Retained CSRs show issuance history. They cannot confirm which certificate the agent currently uses.'
            )}
          </p>
          <SimpleTable
            data={items}
            columns={[
              { label: 'CSR', getter: c => c.metadata.name },
              { label: t('Created'), getter: c => c.metadata.creationTimestamp },
              {
                label: t('Requester'),
                getter: c =>
                  c.metadata.annotations?.['open-cluster-management.io/csr-user'] ||
                  c.jsonData.spec?.username ||
                  '-',
              },
              { label: t('Signer'), getter: c => c.jsonData.spec?.signerName || '-' },
              {
                label: t('Status'),
                getter: c =>
                  c.jsonData.status?.certificate
                    ? t('Issued')
                    : c.jsonData.status?.conditions
                        ?.map((r: { type: string }) => r.type)
                        .join(', ') || t('Pending'),
              },
              {
                label: t('Expires'),
                getter: c => <Expiry time={expiries.get(c.metadata.uid)} now={now} />,
              },
            ]}
          />
        </>
      )}
    </ResourceListState>
  );
}

function AgentConditions({
  connection,
  name,
  hosted,
}: {
  connection: string;
  name: string;
  hosted: boolean;
}) {
  const { t } = useTranslation();
  const result = Klusterlet.useList({ clusters: [connection] });
  const items =
    result.items?.filter(agent =>
      hosted
        ? isHostedMode(agent.deployMode) && agent.clusterName === name
        : !agent.clusterName || agent.clusterName === name
    ) ?? null;
  return (
    <ResourceListState
      result={{ ...result, items }}
      resource="Klusterlet"
      empty={t('No klusterlets found.')}
    >
      {agents =>
        agents.map(agent => (
          <div key={agent.metadata.uid}>
            <strong>{agent.metadata.name}</strong> · {agent.deployMode} · {agent.agentNamespace}
            <ConditionsTable resource={agent.jsonData} />
          </div>
        ))
      }
    </ResourceListState>
  );
}

export function Health({ cluster }: { cluster: ManagedCluster }) {
  const { t } = useTranslation();
  const name = cluster.metadata.name;
  const [lease, error] = K8s.ResourceClasses.Lease.useGet('managed-cluster-lease', name, {
    cluster: cluster.cluster,
  });
  const host = hostingClusterClaim(cluster.clusterClaims);
  const hosted = !!host && host !== name;
  const connections = useHeadlampClustersForSpoke(cluster.cluster, host || name);
  const now = useNow();
  const renewal = lease?.jsonData.spec?.renewTime;
  // The registration controller allows five missed lease renewals.
  const grace = (cluster.jsonData.spec?.leaseDurationSeconds || 60) * 5;
  const drift = clockDrift(cluster);
  const late = renewal && now - Date.parse(renewal) >= grace * 1000;
  const conditions = cluster.jsonData.status?.conditions;
  return (
    <>
      <div>
        {t('Last heartbeat')} ·{' '}
        {error ? (
          <ResourceErrorNotice error={error} resource="Lease" />
        ) : renewal ? (
          <StatusLabel status={drift || late ? 'warning' : 'success'}>
            {renewal} · {drift ? t('Clock out of sync') : late ? t('Lease expired') : t('Current')}
          </StatusLabel>
        ) : (
          t('Unknown')
        )}
      </div>
      {[
        'ManagedClusterConditionAvailable',
        'ManagedClusterJoined',
        ...(clockCondition(cluster) ? ['ManagedClusterConditionClockSynced'] : []),
      ].map(type => {
        const c = getConditionStatus(conditions, type);
        return c && c.status !== 'True' ? (
          <div key={type}>{[type, c.reason, c.message].filter(Boolean).join(' · ')}</div>
        ) : null;
      })}
      {hosted && (
        <p>
          {t('Hosting cluster')} · {host}
        </p>
      )}
      {connections.map(c => (
        <div key={c.name}>
          <Link routeName="ocm-managed" activeCluster={c.name} params={{ cluster: c.name }}>
            {t('Agent')} · {c.namespace} / {c.provider} · {c.name}
          </Link>
          <Expandable title={t('Agent conditions')}>
            <AgentConditions connection={c.name} name={name} hosted={hosted} />
          </Expandable>
        </div>
      ))}
      <Expandable title={t('Certificate requests and renewals')}>
        <Certificates cluster={cluster} />
      </Expandable>
    </>
  );
}
