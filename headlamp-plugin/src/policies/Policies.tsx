import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import {
  DetailsGrid,
  Link,
  SectionBox,
  SimpleTable,
} from '@kinvolk/headlamp-plugin/lib/components/common';
import { Expandable } from '../common/Expandable';
import ManagedClusterLink from '../common/ManagedClusterLink';
import OCMResourceList from '../common/OCMResourceList';
import {
  accessLost,
  ResourceErrorNotice,
  ResourceListState,
  ResourceUnavailable,
} from '../common/ResourceState';
import { SpecEditor } from '../common/SpecEditor';
import StatusLabel from '../common/StatusLabel';
import { DetailCoordinates, useDetailCoordinates } from '../common/useDetailCoordinates';
import { useSelectedNamespaces } from '../common/useSelectedNamespaces';
import { useOCMPageClusters } from '../helpers';
import { policyClusterLabel, rootPolicyLabel } from '../map/resources';
import { Policy } from '../resources';
import { Automations } from './Automation';
import { PolicyDependencies } from './Dependencies';
import { PolicyImpact, Remediation, useReplicaPolicies } from './Governance';
import PolicyPaths from './PolicyPaths';
import { templateDefinitions, Violations } from './Violations';

const complianceStatus = new Map<string | undefined, 'success' | 'error' | 'warning'>([
  ['Compliant', 'success'],
  ['NonCompliant', 'error'],
  ['Pending', 'warning'],
]);

interface ClusterStatus {
  remainingBindings?: { placementBinding: string }[];
  clustername: string;
  clusternamespace?: string;
  compliant?: string;
}

interface TemplateStatus {
  templateMeta?: { name?: string };
  compliant?: string;
  history?: { lastTimestamp?: string; message?: string }[];
}

function Compliance({ state }: { state?: string }) {
  const { t } = useTranslation();
  return (
    <StatusLabel status={complianceStatus.get(state) ?? 'unknown'}>
      {t(state || 'Unknown')}
    </StatusLabel>
  );
}

function clusterStatuses(policy: Policy): ClusterStatus[] {
  return (policy.jsonData.status?.status ?? []).filter((row: ClusterStatus) => row?.clustername);
}

export function PolicyList() {
  const { t } = useTranslation();
  const clusters = useOCMPageClusters();
  const namespace = useSelectedNamespaces();
  const result = Policy.useList({ clusters, namespace });
  return (
    <OCMResourceList<Policy>
      id="ocm-policies"
      title={t('Policies')}
      resource={t('policies')}
      namespaced
      empty={t('No policies found.')}
      result={result}
      columns={[
        'name',
        'cluster',
        'namespace',
        { label: t('Source Policy'), getValue: p => p.metadata.labels?.[rootPolicyLabel] || '-' },
        { label: t('Remediation'), getValue: p => p.jsonData.spec?.remediationAction || '-' },
        {
          label: t('Compliance'),
          getValue: p => t(p.complianceState),
          render: p => <Compliance state={p.complianceState} />,
        },
        {
          label: t('Noncompliant Clusters'),
          getValue: p => {
            const reports = clusterStatuses(p);
            return reports.length
              ? reports.filter(c => c.compliant === 'NonCompliant').length
              : '-';
          },
        },
        'age',
      ]}
    />
  );
}

function TemplateReports({ policies }: { policies: Policy[] }) {
  const { t } = useTranslation();
  const rows = policies.flatMap(policy => {
    const templates: TemplateStatus[] = policy.jsonData.status?.details ?? [];
    const cluster = policy.metadata.labels?.[policyClusterLabel] || policy.metadata.namespace;
    return templates.filter(Boolean).map(template => ({ cluster, policy, ...template }));
  });
  return (
    <SimpleTable
      data={rows}
      emptyMessage={t('No template reports yet.')}
      columns={[
        { label: t('Managed Cluster'), datum: 'cluster' },
        { label: t('Template'), getter: row => row.templateMeta?.name || '-' },
        {
          label: t('Violations'),
          getter: r =>
            r.templateMeta?.name &&
            (r.compliant === 'NonCompliant' ||
              templateDefinitions(r.policy, r.templateMeta.name).some(
                d => d.kind === 'OperatorPolicy'
              )) ? (
              <Expandable title={t('Related resources')}>
                <Violations policy={r.policy} cluster={r.cluster} template={r.templateMeta.name} />
              </Expandable>
            ) : (
              '-'
            ),
        },
        { label: t('Compliance'), getter: row => <Compliance state={row.compliant} /> },
        {
          label: t('Latest Report'),
          getter: (row: TemplateStatus) => {
            const [latest, ...earlier] = row.history ?? [];
            if (!latest) return '-';
            return (
              <div style={{ overflowWrap: 'anywhere' }}>
                <div>{latest.lastTimestamp}</div>
                {latest.message}
                {earlier.length > 0 && (
                  <details>
                    <summary>{t('Earlier Reports')}</summary>
                    {earlier.map((event, i) => (
                      <p key={i}>
                        {event.lastTimestamp} · {event.message}
                      </p>
                    ))}
                  </details>
                )}
              </div>
            );
          },
        },
      ]}
    />
  );
}

function ReplicaReports({ policy }: { policy: Policy }) {
  const { t } = useTranslation();
  const reports = clusterStatuses(policy);
  const namespaces = new Set(reports.map(row => row.clusternamespace));
  const known = namespaces.size > 0 && [...namespaces].every(Boolean);
  // An array of namespaces starts a separate watch per cluster. Use one label selector for a fleet.
  const copies = useReplicaPolicies(
    policy,
    known && namespaces.size === 1 ? ([...namespaces] as string[]) : undefined
  );
  const items =
    copies.items?.filter(copy => !known || namespaces.has(copy.metadata.namespace)) ?? null;
  return (
    <ResourceListState
      result={{ ...copies, items }}
      resource={t('replicated policies')}
      empty={t('No replicated policies found.')}
    >
      {policies => (
        <>
          {policies.map(p => {
            const rootReport = reports.find(
              r =>
                r.clusternamespace === p.metadata.namespace ||
                r.clustername === p.metadata.namespace
            );
            const replica = p.jsonData.status?.compliant;
            return (
              rootReport?.compliant &&
              replica &&
              rootReport.compliant !== replica && (
                <p key={p.metadata.uid}>
                  {p.metadata.namespace} · {t('Hub')} {t(rootReport.compliant)} ≠ {t('Replica')}{' '}
                  {t(replica)} · {p.jsonData.status?.lastEvaluated}
                </p>
              )
            );
          })}
          <TemplateReports policies={policies} />
        </>
      )}
    </ResourceListState>
  );
}

export function PolicyDetail(selected: DetailCoordinates = {}) {
  const { t } = useTranslation();
  const { name, namespace, cluster } = useDetailCoordinates(selected);
  const [policy, error] = Policy.useGet(name!, namespace, { cluster });
  if (!policy || accessLost(error)) {
    return (
      <ResourceUnavailable
        title={t('Policy')}
        resource={t('Policy')}
        loading={t('Loading…')}
        error={error}
      />
    );
  }
  const source = policy.metadata.labels?.[rootPolicyLabel];
  const reports = source ? [] : clusterStatuses(policy);
  return (
    <>
      {error && <ResourceErrorNotice resource={t('Policy')} error={error} hasData />}
      <DetailsGrid
        noDefaultActions
        resourceType={Policy}
        name={policy.metadata.name}
        namespace={policy.metadata.namespace}
        cluster={policy.cluster}
        withEvents
        actions={
          source
            ? []
            : [
                <Remediation key="mode" item={policy} disabled={!!error} />,
                <SpecEditor
                  key="edit-policy"
                  item={policy}
                  currentTargets={reports.map(c => c.clustername)}
                  preview={proposed => <PolicyImpact item={policy} proposed={proposed} />}
                  disabled={!!error}
                />,
              ]
        }
        extraInfo={[
          { name: t('Compliance'), value: <Compliance state={policy.complianceState} /> },
          { name: t('Remediation'), value: policy.jsonData.spec?.remediationAction || '-' },
          {
            name: t('Source Policy'),
            value:
              source && source.includes('.') ? (
                <Link
                  routeName="ocm-policy-detail"
                  params={{
                    cluster: policy.cluster,
                    namespace: source.split('.')[0],
                    name: source.slice(source.indexOf('.') + 1),
                  }}
                >
                  {source}
                </Link>
              ) : (
                '-'
              ),
          },
        ]}
        extraSections={[
          {
            id: 'ocm.policy-paths',
            section: !source && !!policy.jsonData.status?.placement?.length && (
              <PolicyPaths policy={policy} />
            ),
          },
          {
            id: 'ocm.policy-clusters',
            section: !source && (
              <SectionBox title={t('Cluster Compliance')}>
                <SimpleTable
                  data={reports}
                  emptyMessage={t('No cluster reports yet.')}
                  columns={[
                    {
                      label: t('Managed Cluster'),
                      getter: (c: ClusterStatus) => (
                        <ManagedClusterLink hub={policy.cluster} name={c.clustername} />
                      ),
                    },
                    {
                      label: t('Violations'),
                      getter: (row: ClusterStatus) =>
                        row.clusternamespace ? (
                          <Link
                            routeName="ocm-policy-detail"
                            params={{
                              cluster: policy.cluster,
                              namespace: row.clusternamespace,
                              name: policy.metadata.namespace + '.' + policy.metadata.name,
                            }}
                          >
                            {t('View replica')}
                          </Link>
                        ) : (
                          '-'
                        ),
                    },
                    {
                      label: t('Compliance'),
                      getter: (c: ClusterStatus) => <Compliance state={c.compliant} />,
                    },
                    {
                      label: t('Still distributed by'),
                      getter: (c: ClusterStatus) =>
                        c.remainingBindings?.map(b => (
                          <div key={b.placementBinding}>
                            <Link
                              routeName="ocm-placementbinding-detail"
                              params={{
                                cluster: policy.cluster,
                                namespace: policy.metadata.namespace,
                                name: b.placementBinding,
                              }}
                            >
                              {b.placementBinding}
                            </Link>
                          </div>
                        )) || '-',
                    },
                  ]}
                />
              </SectionBox>
            ),
          },
          {
            id: 'ocm.policy-reconciliation',
            section: !source && (
              <Expandable title={t('Compare placement targets and policy replicas')}>
                <PolicyImpact item={policy} proposed={policy.jsonData.spec ?? {}} />
              </Expandable>
            ),
          },
          { id: 'ocm.policy-dependencies', section: <PolicyDependencies policy={policy} /> },
          { id: 'ocm.policy-automation', section: !source && <Automations policy={policy} /> },
          {
            id: 'ocm.policy-reports',
            section: (
              <SectionBox title={t('Template Compliance and Violations')}>
                {source || policy.jsonData.status?.details?.length ? (
                  <TemplateReports policies={[policy]} />
                ) : (
                  <ReplicaReports policy={policy} />
                )}
              </SectionBox>
            ),
          },
        ]}
      />
    </>
  );
}
