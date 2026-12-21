import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Fragment } from 'react';
import PlacementLink from '../common/PlacementLink';
import StatusLabel, { conditionToStatus } from '../common/StatusLabel';
import { replicaSetReport } from '../manifestwork/status';
import { progressingReasons } from '../map/resources';
import { ManifestWorkReplicaSet } from '../resources';

/**
 * Shows `ok` when the condition is true. A false condition shows its reason,
 * or `Not {ok}` if the reason is empty. The type's reason in `progressingReasons` is a warning,
 * and any other false condition is an error. Missing or unknown conditions show `Unknown`.
 */
export function ConditionLabel({
  replicaSet,
  type,
  ok,
}: {
  replicaSet: ManifestWorkReplicaSet;
  type: string;
  ok: string;
}) {
  const { t } = useTranslation();
  const report = replicaSetReport(replicaSet.jsonData, type);
  const condition = report?.condition;
  if (report && !report.current)
    return (
      <StatusLabel status="unknown">
        {condition.status === 'True' ? t(ok) : condition.reason || condition.status} ·{' '}
        {t('Last report (generation unknown)')}
      </StatusLabel>
    );
  if (condition?.status === 'True') return <StatusLabel status="success">{t(ok)}</StatusLabel>;
  if (condition?.status === 'False') {
    return (
      <StatusLabel
        status={conditionToStatus(condition.status, condition.reason, progressingReasons[type])}
      >
        {condition.reason || t(`Not ${ok}`)}
      </StatusLabel>
    );
  }
  return <StatusLabel status="unknown">{t('Unknown')}</StatusLabel>;
}

/** Renders the ManifestWorkReplicaSet's ManifestworkApplied condition as a status badge. */
export function AppliedLabel({ replicaSet }: { replicaSet: ManifestWorkReplicaSet }) {
  return <ConditionLabel replicaSet={replicaSet} type="ManifestworkApplied" ok="Applied" />;
}

/** Links to the Placements that select the clusters a ManifestWorkReplicaSet deploys to. */
export function PlacementLinks({ replicaSet }: { replicaSet: ManifestWorkReplicaSet }) {
  const refs = replicaSet.placementRefs;
  if (refs.length === 0) return <>-</>;

  return (
    <>
      {refs.map((ref, index) => (
        <Fragment key={ref.name}>
          {index > 0 && ', '}
          <PlacementLink
            hub={replicaSet.cluster}
            namespace={replicaSet.metadata.namespace}
            name={ref.name}
          />
        </Fragment>
      ))}
    </>
  );
}
