import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import {
  ConditionsTable,
  DetailsGrid,
  SectionBox,
  SimpleTable,
} from '@kinvolk/headlamp-plugin/lib/components/common';
import PlacementLink from '../common/PlacementLink';
import { DeleteResource } from '../common/ResourceActions';
import { accessLost, ResourceErrorNotice, ResourceUnavailable } from '../common/ResourceState';
import { SpecEditor } from '../common/SpecEditor';
import { DetailCoordinates, useDetailCoordinates } from '../common/useDetailCoordinates';
import { identityKey } from '../common/writes';
import { DeletionImpact } from '../manifestwork/DeletionImpact';
import ManifestsSection from '../manifestwork/ManifestsSection';
import ManifestWorkList from '../manifestwork/ManifestWorkList';
import { replicaSetReport } from '../manifestwork/status';
import { WorkSettings } from '../manifestwork/WorkSettings';
import { ManifestWorkReplicaSet, ReplicaSetSummary } from '../resources';
import { AppliedLabel, ConditionLabel, PlacementLinks } from './ReplicaSetStatus';
import { Strategy } from './Rollout';

type PlacementRef = ManifestWorkReplicaSet['placementRefs'][number];

export default function ManifestWorkReplicaSetDetail(selected: DetailCoordinates = {}) {
  const { t } = useTranslation();
  const { namespace, name, cluster: connection } = useDetailCoordinates(selected);
  const [replicaSet, error] = ManifestWorkReplicaSet.useGet(name!, namespace, {
    cluster: connection,
  });

  if (!replicaSet || accessLost(error)) {
    return (
      <ResourceUnavailable
        title="ManifestWorkReplicaSet"
        resource="ManifestWorkReplicaSet"
        loading={t('Loading ManifestWorkReplicaSet…')}
        error={error}
      />
    );
  }

  const report = replicaSetReport(replicaSet.jsonData, 'ManifestworkApplied');
  const summaries = new Map(
    (report ? replicaSet.placementSummaries : []).map(summary => [summary.name, summary])
  );
  const summaryOf = (ref: PlacementRef): ReplicaSetSummary =>
    summaries.get(ref.name)?.summary ?? {};
  const countColumn = (label: string, key: keyof ReplicaSetSummary) => ({
    label,
    getter: (ref: PlacementRef) => summaryOf(ref)[key] ?? '-',
  });

  return (
    <>
      {error && <ResourceErrorNotice error={error} resource="ManifestWorkReplicaSet" hasData />}
      <DetailsGrid
        noDefaultActions
        resourceType={ManifestWorkReplicaSet}
        actions={[
          <SpecEditor key="edit-replica-set" item={replicaSet} disabled={!!error} />,
          !replicaSet.metadata.ownerReferences?.some(r => r.controller) && (
            <DeleteResource key={identityKey(replicaSet)} item={replicaSet} disabled={!!error}>
              <p>
                {t('Cascade Deletion')} ·{' '}
                {replicaSet.jsonData.spec?.cascadeDeletionPolicy === 'Foreground'
                  ? t('Foreground waits for generated works to be deleted.')
                  : t('Background can remove the replica set before its works disappear.')}
              </p>
              <DeletionImpact
                hub={replicaSet.cluster}
                removal={{
                  namespace: replicaSet.metadata.namespace,
                  owners: [replicaSet.metadata.name],
                }}
              />
            </DeleteResource>
          ),
        ]}
        name={replicaSet.metadata.name}
        cluster={replicaSet.cluster}
        namespace={replicaSet.metadata.namespace}
        withEvents
        extraInfo={[
          {
            name: t('Placements'),
            value: <PlacementLinks replicaSet={replicaSet} />,
          },
          {
            name: t('Cascade Deletion'),
            value: replicaSet.jsonData.spec?.cascadeDeletionPolicy ?? 'Background',
          },
          {
            name: t('Manifests'),
            value: replicaSet.manifests.length.toString(),
          },
          {
            name: t('Placement Status'),
            value: (
              <ConditionLabel replicaSet={replicaSet} type="PlacementVerified" ok="Verified" />
            ),
          },
          {
            name: t('Rollout'),
            value: (
              <ConditionLabel replicaSet={replicaSet} type="PlacementRolledOut" ok="Complete" />
            ),
          },
          {
            name: t('Applied'),
            value: <AppliedLabel replicaSet={replicaSet} />,
          },
          {
            name: t('Available'),
            value: report
              ? `${replicaSet.summary.available ?? '-'}/${replicaSet.summary.total ?? '-'}`
              : t('Pending'),
          },
        ]}
        extraSections={[
          {
            id: 'ocm.placements',
            section: (
              <SectionBox title={t('Placements')}>
                <SimpleTable
                  data={replicaSet.placementRefs}
                  columns={[
                    {
                      label: 'Placement',
                      getter: (ref: PlacementRef) => (
                        <PlacementLink
                          hub={replicaSet.cluster}
                          namespace={replicaSet.metadata.namespace}
                          name={ref.name}
                        />
                      ),
                    },
                    {
                      label: t('Rollout Strategy'),
                      getter: (ref: PlacementRef) => <Strategy strategy={ref.rolloutStrategy} />,
                    },
                    {
                      label: t('Updated / desired'),
                      getter: (ref: PlacementRef) =>
                        (summaryOf(ref).updated ?? '-') +
                        ' / ' +
                        (summaryOf(ref).desiredTotal ?? '-'),
                    },
                    countColumn(t('Progressing'), 'progressing'),
                    countColumn(t('Degraded'), 'degraded'),
                    {
                      label: t('Available Decision Groups'),
                      getter: (ref: PlacementRef) =>
                        summaries.get(ref.name)?.availableDecisionGroups || '-',
                    },
                    countColumn(t('ManifestWorks'), 'total'),
                    countColumn(t('Applied'), 'applied'),
                    countColumn(t('Available'), 'available'),
                  ]}
                />
              </SectionBox>
            ),
          },
          {
            id: 'ocm.template-settings',
            section: (
              <SectionBox title={t('Work settings')}>
                <WorkSettings spec={replicaSet.jsonData.spec?.manifestWorkTemplate} />
              </SectionBox>
            ),
          },
          {
            id: 'ocm.template-manifests',
            section: <ManifestsSection owner={replicaSet} manifests={replicaSet.manifests} />,
          },
          { id: 'ocm.manifest-works', section: <ManifestWorkList replicaSet={replicaSet} /> },
          {
            id: 'ocm.conditions',
            section: (
              <SectionBox title={t('Conditions')}>
                <ConditionsTable resource={replicaSet.jsonData} />
              </SectionBox>
            ),
          },
        ]}
      />
    </>
  );
}
