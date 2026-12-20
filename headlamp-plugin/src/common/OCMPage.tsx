import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Loader, SectionBox } from '@kinvolk/headlamp-plugin/lib/components/common';
import { type ReactNode, useMemo } from 'react';
import { useConnectionLabels } from '../clusters/connectionLabels';
import { OCMPageConnections, type OCMRole, type PageConnections, useOCMContext } from '../helpers';
import { ResourceErrorNotice } from './ResourceState';

export function usePageConnectionValue(multipleSelected: boolean, matchingClusters?: string[]) {
  const { t } = useTranslation();
  const { label } = useConnectionLabels();
  // The host returns a new `t` on every render, so depend on the translated text.
  const clusterHeader = t('Cluster');
  // A stable value keeps context consumers from re-rendering with every page render.
  return useMemo<PageConnections>(
    () => ({
      clusters: matchingClusters,
      label,
      // Headlamp hides its standard cluster column for single-connection views.
      clusterColumn: multipleSelected
        ? {
            id: 'cluster',
            label: clusterHeader,
            getValue: (row: { cluster: string }) => label(row.cluster),
          }
        : 'cluster',
    }),
    [matchingClusters, label, multipleSelected, clusterHeader]
  );
}

export default function OCMPage({
  clusterRole,
  title,
  children,
}: {
  clusterRole: OCMRole | 'issues';
  title: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const clusters = K8s.useSelectedClusters();
  const context = useOCMContext(clusters);
  const role = clusterRole === 'issues' ? 'hub' : clusterRole;
  const matchingClusters = context.type === 'ready' ? context[role].clusters : undefined;
  const base = usePageConnectionValue(clusters.length > 1, matchingClusters);
  const connections = useMemo(
    () =>
      context.type === 'ready' && clusterRole === 'issues'
        ? { ...base, fleetClusters: context.fleet.clusters }
        : context.type === 'ready' && clusterRole === 'managed'
        ? {
            ...base,
            agents: context.managed.agents,
            applied: context.managed.applied,
            claims: context.managed.claims,
            properties: context.managed.properties,
          }
        : base,
    [base, context, clusterRole]
  );
  if (context.type === 'loading')
    return (
      <SectionBox title={t(title)}>
        <Loader title={t('Discovering Open Cluster Management APIs…')} />
      </SectionBox>
    );

  const matching = context[role].clusters;
  const errors =
    clusterRole === 'issues'
      ? [...context.hub.errors, ...context.fleet.errors]
      : context[role].errors;
  const notices = [...new Map(errors.map(e => [e.cluster, e])).values()].map(
    ({ cluster, error }) => (
      <ResourceErrorNotice
        key={cluster}
        error={error}
        resource={t('Open Cluster Management API discovery on {{cluster}}', {
          cluster: connections.label(cluster),
        })}
      />
    )
  );
  if (matching.length || connections.fleetClusters?.length)
    return (
      <OCMPageConnections.Provider value={connections}>
        {notices}
        {children}
      </OCMPageConnections.Provider>
    );
  return (
    <SectionBox title={t(title)}>
      {notices}
      {!errors.length &&
        (clusterRole === 'fleet' ? (
          <p>{t('FleetConfig is unavailable on the selected connections.')}</p>
        ) : context.hub.clusters.length && clusterRole === 'managed' ? (
          <p>{t('Switch to a managed cluster to view its agents.')}</p>
        ) : context.managed.clusters.length ? (
          <p>{t('Switch to an OCM hub cluster to view its fleet.')}</p>
        ) : (
          <p>{t('Open Cluster Management APIs are unavailable on the selected clusters.')}</p>
        ))}
    </SectionBox>
  );
}
