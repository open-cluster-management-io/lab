import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import {
  ConditionsTable,
  DetailsGrid,
  SectionBox,
  SimpleTable,
} from '@kinvolk/headlamp-plugin/lib/components/common';
import { Expandable } from '../common/Expandable';
import ManagedClusterLink from '../common/ManagedClusterLink';
import { DeleteResource } from '../common/ResourceActions';
import { accessLost, ResourceErrorNotice, ResourceUnavailable } from '../common/ResourceState';
import { SpecEditor } from '../common/SpecEditor';
import { ConditionStatusLabel } from '../common/StatusLabel';
import { DetailCoordinates, useDetailCoordinates } from '../common/useDetailCoordinates';
import { gateEnabled, useHubManager } from '../common/useHubManager';
import { identityKey } from '../common/writes';
import { getConditionStatus } from '../helpers';
import { WorkTrace } from '../managed/Trace';
import { ManifestWork } from '../resources';
import { DeletionImpact } from './DeletionImpact';
import { ExecutorDiagnostics } from './Executor';
import ManifestsSection from './ManifestsSection';
import {
  completed,
  currentManifests,
  deletionDeadline,
  isIssue,
  ManifestStatus,
  workCondition,
  workState,
} from './status';
import { WorkSettings } from './WorkSettings';
import WorkSource, { workController } from './WorkSource';
import { WorkStateLabel } from './WorkStateLabel';

const wrapAnywhere = { overflowWrap: 'anywhere' } as const;

function conditionIssues({ conditions }: ManifestStatus) {
  const issues = conditions?.filter(c => isIssue(c) && (c.reason || c.message));
  if (!issues?.length) return '-';
  return issues.map(c => (
    <div key={c.type} style={wrapAnywhere}>
      {[`${c.type}=${c.status}`, c.reason, c.message].filter(Boolean).join(' · ')}
    </div>
  ));
}

function FeedbackValues({ statusFeedback, conditions }: ManifestStatus) {
  const { t } = useTranslation();
  const values = statusFeedback?.values;
  return (
    <>
      {conditions?.some(c => c.type === 'StatusFeedbackSynced' && c.status === 'False') && (
        <strong>{t('Feedback failed. Values may be incomplete.')}</strong>
      )}
      {values?.length
        ? values.map(({ name, fieldValue }) => (
            <div key={name} style={wrapAnywhere}>
              <strong>{name}</strong>{' '}
              <code>
                {String(
                  fieldValue.integer ??
                    fieldValue.boolean ??
                    fieldValue.string ??
                    fieldValue.jsonRaw ??
                    '-'
                )}
              </code>
            </div>
          ))
        : '-'}
    </>
  );
}

function CompletionDeadline({ hub, deadline }: { hub: string; deadline: string }) {
  const { t } = useTranslation();
  const enabled = gateEnabled(
    useHubManager(hub),
    'workConfiguration',
    'CleanUpCompletedManifestWork'
  );
  return (
    <p>
      {enabled ? t('Eligible for deletion from') : t('Completion TTL deadline')} · {deadline}
      <br />
      CleanUpCompletedManifestWork ·{' '}
      {enabled === undefined ? t('Unknown') : enabled ? t('Enabled') : t('Disabled')}
    </p>
  );
}

export default function ManifestWorkDetail(selected: DetailCoordinates = {}) {
  const { t } = useTranslation();
  const { namespace, name, cluster: connection } = useDetailCoordinates(selected);
  const [work, error] = ManifestWork.useGet(name!, namespace, { cluster: connection });

  if (!work || accessLost(error)) {
    return (
      <ResourceUnavailable
        title="ManifestWork"
        resource="ManifestWork"
        loading={t('Loading ManifestWork…')}
        error={error}
      />
    );
  }

  const applied = workCondition(work.jsonData, 'Applied');
  const available = workCondition(work.jsonData, 'Available');
  const state = workState(work.jsonData);
  const controller = workController(work);

  const currentStatuses = currentManifests(work.jsonData);
  const complete = completed(work.jsonData);
  const deadline =
    controller !== 'ManifestWorkReplicaSet' &&
    !work.metadata.deletionTimestamp &&
    deletionDeadline(work.jsonData, work.jsonData.spec?.deleteOption?.ttlSecondsAfterFinished);

  const conditionLabel = (row: ManifestStatus, type: string) => (
    <ConditionStatusLabel status={getConditionStatus(row.conditions, type)?.status} />
  );

  return (
    <>
      {error && <ResourceErrorNotice error={error} resource="ManifestWork" hasData />}
      <DetailsGrid
        noDefaultActions
        resourceType={ManifestWork}
        actions={
          controller || work.metadata.deletionTimestamp
            ? []
            : [
                ...(!complete
                  ? [<SpecEditor key="edit-work" item={work} disabled={!!error} />]
                  : []),
                <DeleteResource key={identityKey(work)} item={work} disabled={!!error}>
                  <p>
                    {t(
                      'Work deletion can remove the following resources from the managed cluster. Check the retention policy.'
                    )}
                  </p>
                  <WorkSettings spec={work.jsonData.spec} work={work.jsonData} />
                  <DeletionImpact work={work} />
                </DeleteResource>,
              ]
        }
        name={work.metadata.name}
        cluster={work.cluster}
        namespace={work.metadata.namespace}
        withEvents
        extraInfo={[
          {
            name: t('Status'),
            value: <WorkStateLabel state={state} />,
          },
          {
            name: t('Source'),
            value: <WorkSource work={work} detail />,
          },
          {
            name: t('Target Cluster'),
            value: <ManagedClusterLink hub={work.cluster} name={work.metadata.namespace} />,
          },
          {
            name: t('Manifests'),
            value: work.manifestCount.toString(),
          },
          {
            name: t('Applied'),
            value: (
              <ConditionStatusLabel
                status={applied?.status}
                whenTrue={t('Applied')}
                whenFalse={t('Not Applied')}
              />
            ),
          },
          {
            name: t('Available'),
            value: (
              <ConditionStatusLabel
                status={available?.status}
                whenTrue={t('Available')}
                whenFalse={t('Unavailable')}
              />
            ),
          },
        ]}
        extraSections={[
          {
            id: 'ocm.work-settings',
            section: (
              <SectionBox title={t('Work settings')}>
                {complete && (
                  <p>
                    {t('Complete')} · {complete.lastTransitionTime} ·{' '}
                    {t('The agent no longer updates this work.')}
                  </p>
                )}
                {deadline && <CompletionDeadline hub={work.cluster} deadline={deadline} />}
                <WorkSettings spec={work.jsonData.spec} work={work.jsonData} />
                <ExecutorDiagnostics work={work} />
                <Expandable title={t('Trace to spoke')}>
                  <WorkTrace item={work} />
                </Expandable>
              </SectionBox>
            ),
          },
          {
            id: 'ocm.manifests',
            section: <ManifestsSection owner={work} manifests={work.manifests} />,
          },
          {
            id: 'ocm.resource-status',
            section:
              currentStatuses.length > 0 ? (
                <SectionBox title={t('Resource Status')}>
                  <SimpleTable
                    data={currentStatuses}
                    columns={[
                      {
                        label: t('Kind'),
                        getter: (r: ManifestStatus) => r.resourceMeta?.kind ?? '-',
                      },
                      {
                        label: t('Name'),
                        getter: (r: ManifestStatus) => r.resourceMeta?.name ?? '-',
                      },
                      {
                        label: t('Namespace'),
                        getter: (r: ManifestStatus) => r.resourceMeta?.namespace || '-',
                      },
                      { label: t('Applied'), getter: r => conditionLabel(r, 'Applied') },
                      { label: t('Available'), getter: r => conditionLabel(r, 'Available') },
                      { label: t('Reason'), getter: conditionIssues },
                      {
                        label: t('Feedback'),
                        getter: (row: ManifestStatus) => <FeedbackValues {...row} />,
                      },
                    ]}
                  />
                </SectionBox>
              ) : null,
          },
          {
            id: 'ocm.conditions',
            section: (
              <SectionBox title={t('Conditions')}>
                <ConditionsTable resource={work.jsonData} />
              </SectionBox>
            ),
          },
        ]}
      />
    </>
  );
}
