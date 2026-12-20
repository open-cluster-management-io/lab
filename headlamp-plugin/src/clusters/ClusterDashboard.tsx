import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SectionBox, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Box, Stack } from '@mui/material';
import { ReactNode } from 'react';
import { InstallAddOn } from '../addons/AddOnActions';
import { installationHealth } from '../addons/configuration';
import AddOnLink from '../common/AddOnLink';
import { Expandable } from '../common/Expandable';
import PlacementLink from '../common/PlacementLink';
import {
  isResourceListLoading,
  ResourceErrorNotice,
  ResourceListResult,
  scopedList,
} from '../common/ResourceState';
import { getConditionStatus } from '../helpers';
import { workFeedbackFailures, workIssue, workState } from '../manifestwork/status';
import { clusterSetContains, list, placementLabel } from '../map/resources';
import { useDecisionReports } from '../placements/reports';
import {
  ClusterManagementAddOn,
  ManagedCluster,
  ManagedClusterAddOn,
  ManagedClusterSet,
  ManifestWork,
  Policy,
} from '../resources';
import { Access } from './Access';
import { ClusterDeletion } from './ClusterDeletion';
import { Health } from './Health';
import { ChangeMembership } from './SetActions';

interface RecordState {
  name: string;
  link: ReactNode;
  state: string;
  reason?: string;
  healthy: boolean;
  available?: boolean;
}

function isAvailable(result: ResourceListResult<unknown>) {
  return !result.error && !isResourceListLoading(result);
}

function SummaryCard({
  title,
  result,
  rows,
  description,
  pending,
}: {
  title: string;
  result: ResourceListResult<unknown>;
  rows: RecordState[];
  description?: string;
  pending?: string[];
}) {
  const { t } = useTranslation();
  const available = isAvailable(result);
  const count = available
    ? description
      ? rows.filter(r => r.available ?? r.healthy).length + ' / ' + rows.length + ' ' + description
      : pending?.length
      ? t('{{count}} confirmed, others pending', { count: rows.length })
      : rows.length + ' ' + t('selected')
    : result.error
    ? t('Unavailable')
    : t('Loading…');
  return (
    <Box sx={{ flex: '1 1 160px', border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5 }}>
      <strong>{title}</strong>
      {available && (rows.length || pending?.length) ? (
        <Expandable title={count}>
          {!!pending?.length && (
            <div>
              {t('Waiting for placement decisions')} · {pending.join(', ')}
            </div>
          )}
          {rows.map(r => (
            <div key={r.name}>
              {r.link} · {t(r.state)}
            </div>
          ))}
        </Expandable>
      ) : (
        <div>{count}</div>
      )}
    </Box>
  );
}

export default function ClusterDashboard({
  cluster,
  disabled,
}: {
  cluster: ManagedCluster;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const hub = cluster.cluster;
  const namespace = cluster.metadata.name;
  const clusters = [hub];
  const scope = { clusters, namespace };
  const sets = scopedList(ManagedClusterSet.useList({ clusters }));
  const decisions = useDecisionReports(hub);
  const works = scopedList(ManifestWork.useList(scope), hub);
  const addons = scopedList(ManagedClusterAddOn.useList(scope), hub);
  const definitions = scopedList(ClusterManagementAddOn.useList({ clusters }));
  const policies = scopedList(Policy.useList(scope), hub);
  const selected = new Map<string, RecordState>();
  for (const d of decisions.items ?? []) {
    const name = d.metadata.labels?.[placementLabel];
    if (!name || !d.decisions?.some(c => c.clusterName === namespace)) continue;
    const key = d.metadata.namespace + '/' + name;
    selected.set(key, {
      name: key,
      state: 'selected',
      healthy: true,
      link: (
        <PlacementLink hub={hub} namespace={d.metadata.namespace} name={name}>
          {key}
        </PlacementLink>
      ),
    });
  }
  const workRows = (works.items ?? []).map(w => {
    const state = workState(w.jsonData);
    const condition = workIssue(w.jsonData);
    const failures = workFeedbackFailures(w.jsonData);
    const available = state === 'Available' || state === 'Complete';
    return {
      name: w.metadata.name,
      link: <Link kubeObject={w}>{w.metadata.name}</Link>,
      state: available && failures.length ? 'Feedback sync failed' : state,
      available,
      healthy: available && !failures.length,
      reason: [state !== 'Pending' && (condition?.message || condition?.reason), ...failures]
        .filter(Boolean)
        .join(' · '),
    };
  });
  const addonRows = (addons.items ?? []).map(a => {
    const { state, reason } = installationHealth(a.jsonData.status);
    const name = a.metadata.name;
    return {
      name,
      state,
      healthy: state === 'Available',
      available: getConditionStatus(a.jsonData.status?.conditions, 'Available')?.status === 'True',
      reason: reason?.message || reason?.reason,
      link: <AddOnLink hub={hub} name={name} />,
    };
  });
  const policyRows = (policies.items ?? []).map(p => ({
    name: p.metadata.name,
    state: p.complianceState,
    healthy: p.complianceState === 'Compliant',
    link: <Link kubeObject={p}>{p.metadata.name}</Link>,
    reason: list(p.jsonData.status?.details).find(d => d.compliant === 'NonCompliant')?.history?.[0]
      ?.message,
  }));
  const memberships = sets.items?.filter(s => clusterSetContains(s.jsonData, cluster.jsonData));
  const sections = [
    {
      title: t('Placements'),
      result: decisions,
      pending: decisions.pending.map(p => p.metadata.namespace + '/' + p.metadata.name),
      rows: [...selected.values()],
    },
    { title: t('ManifestWorks'), result: works, rows: workRows, description: t('available') },
    { title: t('Add-ons'), result: addons, rows: addonRows, description: t('available') },
    { title: t('Policies'), result: policies, rows: policyRows, description: t('Compliant') },
  ];
  const issues = sections.flatMap(({ title, result, rows }) =>
    isAvailable(result) ? rows.filter(r => !r.healthy).map(r => ({ ...r, resource: title })) : []
  );
  return (
    <SectionBox title={t('Cluster operations')}>
      <Stack spacing={2}>
        {cluster.metadata.deletionTimestamp && (
          <ClusterDeletion cluster={cluster} works={works} addons={addons} />
        )}
        <Health cluster={cluster} />
        {sets.error ? (
          <ResourceErrorNotice resource={t('Cluster Sets')} error={sets.error} />
        ) : (
          <div>
            {t('Cluster Sets')} ·{' '}
            {isResourceListLoading(sets)
              ? t('Loading…')
              : memberships?.map(s => s.metadata.name).join(', ') || '-'}
          </div>
        )}
        <Stack direction="row" spacing={1}>
          <ChangeMembership
            cluster={cluster}
            sets={sets.items ?? []}
            unavailable={disabled || !isAvailable(sets)}
          />
          <InstallAddOn
            cluster={cluster}
            definitions={definitions.items ?? []}
            installed={addons.items ?? []}
            unavailable={disabled || !isAvailable(definitions) || !isAvailable(addons)}
          />
        </Stack>
        {definitions.error && (
          <ResourceErrorNotice error={definitions.error} resource="ClusterManagementAddOn" />
        )}
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          {sections.map(section => (
            <SummaryCard key={section.title} {...section} />
          ))}
        </Box>
        {sections.map(
          ({ title, result }) =>
            result.error && (
              <ResourceErrorNotice key={title} error={result.error} resource={title} />
            )
        )}
        {!!issues.length && (
          <SimpleTable
            data={issues}
            columns={[
              { label: t('Needs attention'), getter: r => r.link },
              { label: t('Resource type'), datum: 'resource' },
              { label: t('Status'), getter: r => t(r.state) },
              { label: t('Reason'), getter: r => r.reason || '-' },
            ]}
          />
        )}
        <Expandable title={t('Service accounts and permissions')}>
          <Access cluster={cluster} />
        </Expandable>
      </Stack>
    </SectionBox>
  );
}
