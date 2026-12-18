import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Loader, SectionBox } from '@kinvolk/headlamp-plugin/lib/components/common';
import { type ReactNode, useMemo } from 'react';
import { useConnectionLabels } from '../clusters/connectionLabels';
import { OCMPageConnections, type PageConnections, useOCMContext } from '../helpers';
import { ResourceErrorNotice } from './ResourceState';

export function usePageConnectionValue(multipleSelected: boolean, matchingClusters?: string[]) {
  const { t } = useTranslation();
  const { label } = useConnectionLabels();
  // A stable value keeps context consumers from re-rendering with every page render.
  return useMemo<PageConnections>(
    () => ({
      clusters: matchingClusters,
      label,
      // Headlamp hides its standard cluster column for single-connection views.
      clusterColumn: multipleSelected
        ? {
            id: 'cluster',
            label: t('Cluster'),
            getValue: (row: { cluster: string }) => label(row.cluster),
          }
        : 'cluster',
    }),
    [matchingClusters, label, multipleSelected, t]
  );
}

export default function OCMPage({
  clusterRole,
  title,
  children,
}: {
  clusterRole: 'hub' | 'managed';
  title: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const clusters = K8s.useSelectedClusters();
  const context = useOCMContext(clusters);
  const matchingClusters = context.type === 'ready' ? context[clusterRole].clusters : undefined;
  const connections = usePageConnectionValue(clusters.length > 1, matchingClusters);
  if (context.type === 'loading')
    return (
      <SectionBox title={t(title)}>
        <Loader title={t('Discovering Open Cluster Management APIs…')} />
      </SectionBox>
    );

  const { clusters: matching, errors } = context[clusterRole];
  const notices = errors.map(({ cluster, error }) => (
    <ResourceErrorNotice
      key={cluster}
      error={error}
      resource={t('Open Cluster Management API discovery on {{cluster}}', {
        cluster: connections.label(cluster),
      })}
    />
  ));
  if (matching.length)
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
        (context.hub.clusters.length ? (
          <p>{t('Switch to a managed cluster to view its agents.')}</p>
        ) : context.managed.clusters.length ? (
          <p>{t('Switch to an OCM hub cluster to view its fleet.')}</p>
        ) : (
          <p>{t('Open Cluster Management APIs are unavailable on the selected clusters.')}</p>
        ))}
    </SectionBox>
  );
}
