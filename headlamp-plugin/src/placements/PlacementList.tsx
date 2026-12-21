import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { customResourceNameColumn } from '../common/CustomResourceLink';
import ManagedClusterLink from '../common/ManagedClusterLink';
import OCMResourceList from '../common/OCMResourceList';
import { useConditionColumn } from '../common/StatusLabel';
import { useSelectedNamespaces } from '../common/useSelectedNamespaces';
import { useOCMPageClusters } from '../helpers';
import { AddOnPlacementScore, Placement } from '../resources';
import { schedulingWarnings } from './Impact';

/** Kept apart from the placements so score updates re-render only this table. */
export function AddOnScoreList() {
  const { t } = useTranslation();
  const clusters = useOCMPageClusters();
  const namespace = useSelectedNamespaces();
  const scores = AddOnPlacementScore.useList({ clusters, namespace });
  return (
    <OCMResourceList<AddOnPlacementScore>
      id="ocm-addonplacementscores"
      title={t('Add-on Scores')}
      namespaced
      result={scores}
      resource="AddOnPlacementScore"
      empty={t('No matching score reports found.')}
      columns={[
        customResourceNameColumn(t('Name'), AddOnPlacementScore),
        'cluster',
        {
          label: t('Managed Cluster'),
          getValue: score => score.metadata.namespace,
          render: score => (
            <ManagedClusterLink hub={score.cluster} name={score.metadata.namespace} />
          ),
        },
        {
          label: t('Add-on Scores'),
          getValue: score => score.scores.map(s => s.name + ' = ' + s.value).join(', ') || '-',
        },
        { label: t('Valid Until'), getValue: score => score.jsonData.status?.validUntil || '-' },
        'age',
      ]}
    />
  );
}

export default function PlacementList() {
  const { t } = useTranslation();
  const conditionColumn = useConditionColumn();
  const clusters = useOCMPageClusters();
  const namespace = useSelectedNamespaces();
  const result = Placement.useList({ clusters, namespace });

  return (
    <OCMResourceList<Placement>
      id="ocm-placements"
      title={t('Placements')}
      namespaced
      result={result}
      resource={t('placements')}
      empty={t('No placements found.')}
      columns={[
        'name',
        'cluster',
        'namespace',
        {
          label: t('Cluster Sets'),
          getValue: (p: InstanceType<typeof Placement>) =>
            p.jsonData.spec?.clusterSets?.join(', ') || '-',
        },
        {
          label: t('Selected'),
          getValue: (p: InstanceType<typeof Placement>) =>
            `${p.numberOfSelectedClusters}` +
            (p.jsonData.spec?.numberOfClusters !== undefined
              ? ` / ${p.jsonData.spec.numberOfClusters}`
              : ''),
        },
        {
          label: t('Scheduling'),
          getValue: p =>
            schedulingWarnings(p.metadata, p.jsonData.spec)
              .map(w => t(w))
              .join(' · ') || '-',
        },
        conditionColumn(t('Status'), 'PlacementSatisfied', t('Satisfied'), t('Not Satisfied')),
        'age',
      ]}
    />
  );
}
