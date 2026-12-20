import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import ManagedClusterLink from '../common/ManagedClusterLink';
import {
  isResourceListLoading,
  ResourceErrorNotice,
  ResourceListState,
  scopedList,
} from '../common/ResourceState';
import { useNow } from '../common/useNow';
import { list } from '../map/resources';
import {
  AddOnPlacementScore,
  ManagedCluster,
  ManagedClusterSet,
  ManagedClusterSetBinding,
  Placement,
} from '../resources';
import { DecisionGroups } from './DecisionGroups';
import { AffectedResources, SchedulingWarnings } from './Impact';
import { eligibility, placementProblem, selectionChecks } from './selection';
import { Simulation } from './Simulation';

export default function Candidates({
  placement,
  selected,
  scores,
  proposed,
  creating,
}: {
  placement: Pick<Placement, 'cluster' | 'metadata' | 'jsonData'>;
  proposed?: Record<string, any>;
  creating?: boolean;
  selected?: Set<string>;
  scores?: Map<string, number>;
}) {
  const { t } = useTranslation();
  const hub = placement.cluster;
  const clusters = [hub];
  const members = scopedList(ManagedCluster.useList({ clusters }));
  const sets = scopedList(ManagedClusterSet.useList({ clusters }));
  const bindings = scopedList(
    ManagedClusterSetBinding.useList({
      clusters,
      namespace: placement.metadata.namespace,
    }),
    hub
  );
  const spec = placement.jsonData.spec ?? {};
  const next = proposed ?? spec;
  const scoreNames = new Set(
    list(next.prioritizerPolicy?.configurations)
      .map(c => c.scoreCoordinate?.addOn?.resourceName)
      .filter(Boolean)
  );
  const reports = scopedList(
    AddOnPlacementScore.useList({ clusters: scoreNames.size ? clusters : [] }),
    hub
  );
  // Invalidate a prediction as soon as a score or toleration expires.
  const now = useNow(
    scoreNames.size > 0 ||
      [...list(placement.jsonData.spec?.tolerations), ...list(proposed?.tolerations)].some(
        rule => rule.tolerationSeconds !== undefined
      )
  );
  const impact = (removed?: string[], added?: string[]) => (
    <AffectedResources
      hub={hub}
      namespace={placement.metadata.namespace}
      name={placement.metadata.name}
      selected={selected}
      creating={creating}
      removed={removed}
      added={added}
    />
  );
  const problem = placementProblem(proposed ?? placement.jsonData.spec);
  if (problem) return <Alert severity="warning">{t(problem)}</Alert>;
  if (sets.error || bindings.error || members.error)
    return (
      <>
        {members.error && <ResourceErrorNotice error={members.error} resource="ManagedCluster" />}
        {proposed && (
          <>
            <SchedulingWarnings metadata={placement.metadata} spec={proposed} />
            {selected && proposed.numberOfClusters === 0 ? impact([...selected], []) : impact()}
          </>
        )}
        {sets.error && <ResourceErrorNotice error={sets.error} resource="ManagedClusterSet" />}
        {bindings.error && (
          <ResourceErrorNotice error={bindings.error} resource="ManagedClusterSetBinding" />
        )}
      </>
    );
  if (isResourceListLoading(sets) || isResourceListLoading(bindings)) return <p>{t('Loading…')}</p>;
  const deleting = [...sets.items, ...bindings.items].filter(s => s.metadata.deletionTimestamp);
  const bound = new Set(
    bindings.items.filter(b => !b.metadata.deletionTimestamp).map(b => b.metadata.name)
  );
  const available = sets.items.map(set => set.jsonData);
  const scoreData =
    scoreNames.size &&
    !reports.error &&
    reports.items
      ?.filter(r => scoreNames.has(r.metadata.name))
      .map(r => [
        r.metadata.namespace,
        r.metadata.name,
        r.scores,
        Date.parse(r.jsonData.status?.validUntil) <= now,
      ]);
  return (
    <>
      <p>
        {t(
          'Checks use current inputs. CEL, ranking and the final decision belong to the scheduler.'
        )}
      </p>
      {!!deleting.length && (
        <Alert severity="warning">
          {t('Deleting')} ·{' '}
          {deleting
            .map(s => [s.kind, s.metadata.namespace, s.metadata.name].filter(Boolean).join('/'))
            .join(', ')}
        </Alert>
      )}
      {!members.items?.length &&
        !isResourceListLoading(members) &&
        proposed &&
        selected &&
        next.numberOfClusters === 0 &&
        impact([...selected], [])}
      <ResourceListState
        result={members}
        resource={t('managed clusters')}
        empty={t('No managed clusters found.')}
      >
        {items => {
          const rows = items.map(item => {
            const name = item.metadata.name;
            const chosen = selected?.has(name);
            const check = selectionChecks(next, item.jsonData, available, bound, chosen, now);
            const before = creating
              ? 'Excluded'
              : proposed
              ? eligibility(selectionChecks(spec, item.jsonData, available, bound, chosen, now))
              : eligibility(check);
            const after = eligibility(check);
            const reasons = [];
            if (check.deleting) reasons.push(t('Deleting'));
            if (!check.memberships.length) reasons.push(t('No matching cluster set'));
            else if (!check.bound.length) reasons.push(t('No binding in this namespace'));
            else if (!check.eligible.length) reasons.push(t('Outside requested cluster sets'));
            check.failures.forEach((fields, i) =>
              reasons.push(
                '#' + (i + 1) + ' ' + t('Mismatch') + ' · ' + fields.map(f => t(f)).join(', ')
              )
            );
            if (check.unresolved) reasons.push(t('CEL evaluation required'));
            if (check.blocked.length)
              reasons.push(t('Untolerated taints') + ' · ' + check.blocked.join(', '));
            if (check.unknown.length) reasons.push(t('Unknown') + ' · ' + check.unknown.join(', '));
            if (check.expirations.length)
              reasons.push(t('Tolerance ends') + ' · ' + check.expirations.join(', '));
            return {
              name,
              before,
              after,
              chosen,
              ...check,
              reason: reasons.join(' / ') || t('Passes visible checks'),
            };
          });
          const added = rows
            .filter(r => r.before === 'Excluded' && r.after === 'Candidate')
            .map(r => r.name);
          const lost = rows
            .filter(r => r.before === 'Candidate' && r.after === 'Excluded')
            .map(r => r.name);
          const visibleNames = new Set(rows.map(r => r.name));
          const unverified = [...(selected ?? [])].filter(n => !visibleNames.has(n));
          const removed =
            next.numberOfClusters === 0
              ? [...(selected ?? [])]
              : rows.filter(r => r.chosen && r.after === 'Excluded').map(r => r.name);
          const candidates = rows.filter(r => r.after === 'Candidate');
          const fits =
            next.numberOfClusters === undefined ||
            next.numberOfClusters === null ||
            (!unverified.length &&
              !rows.some(r => r.after === 'Unknown') &&
              candidates.length <= next.numberOfClusters);
          const possible = selected ? candidates.filter(r => !r.chosen).map(r => r.name) : [];
          const entering = fits ? possible : [];
          return (
            <>
              {proposed && (
                <>
                  <SchedulingWarnings metadata={placement.metadata} spec={proposed} />
                  {!!unverified.length && next.numberOfClusters !== 0 && (
                    <p>
                      {t('Not verified')} · {unverified.join(', ')}
                    </p>
                  )}
                  <p>
                    {t('Candidates')} · {rows.filter(r => r.before === 'Candidate').length} →{' '}
                    {candidates.length} · {t('Requested Clusters')}{' '}
                    {String(next.numberOfClusters ?? t('Any'))}
                  </p>
                  {selected &&
                    next.numberOfClusters > selected.size - removed.length &&
                    !fits &&
                    possible.length > 0 && (
                      <p>
                        {t('Additional clusters may enter distribution depending on ranking.')} ·{' '}
                        {possible.join(', ')}
                      </p>
                    )}
                  <p>
                    +{added.length} {added.join(', ')} / −{lost.length} {lost.join(', ')}
                  </p>
                  <p>
                    {t('Unknown')} ·{' '}
                    {rows
                      .filter(r => r.after === 'Unknown' || r.before === 'Unknown')
                      .map(r => r.name)
                      .join(', ') || '-'}
                  </p>
                  <p>
                    {t('Selected clusters failing proposed checks')} ·{' '}
                    {selected ? removed.join(', ') || '-' : t('Unknown')}
                  </p>
                  {selected &&
                    next.numberOfClusters > 0 &&
                    selected.size - removed.length > next.numberOfClusters && (
                      <p>
                        {t('Additional clusters may leave distribution depending on ranking.')} ·{' '}
                        {selected.size - removed.length - next.numberOfClusters}
                      </p>
                    )}
                </>
              )}
              <Simulation
                placement={placement}
                snapshot={[
                  scoreData,
                  reports.error?.status,
                  reports.isFetching,
                  reports.error?.message,
                  sets.items.map(s => [
                    s.metadata.uid,
                    s.metadata.deletionTimestamp,
                    s.jsonData.spec,
                  ]),
                  bindings.items.map(b => [
                    b.metadata.uid,
                    b.metadata.deletionTimestamp,
                    b.jsonData.status?.conditions,
                  ]),
                  rows.map((r, i) => [
                    r.name,
                    r.eligible,
                    r.after,
                    items[i].metadata.uid,
                    items[i].metadata.labels,
                    items[i].jsonData.spec?.taints,
                    items[i].jsonData.status?.clusterClaims,
                    items[i].jsonData.status?.allocatable,
                  ]),
                ]}
                proposed={proposed}
                eligible={rows.filter(r => r.eligible.length).map(r => r.name)}
                selected={selected}
                renderImpact={prediction => (
                  <>
                    {prediction?.removed && prediction.added ? (
                      <>
                        <strong>{t('Impact based on simulated targets')}</strong>
                        {impact(prediction.removed, prediction.added)}
                      </>
                    ) : (
                      proposed && impact(removed, entering)
                    )}
                    <DecisionGroups
                      spec={spec}
                      proposed={proposed}
                      selected={creating ? undefined : selected}
                      scores={scores}
                      members={items}
                      candidates={rows}
                      predicted={prediction}
                    />
                  </>
                )}
              />
              <SimpleTable
                data={rows}
                columns={[
                  {
                    label: t('Cluster'),
                    getter: r => <ManagedClusterLink hub={hub} name={r.name} />,
                  },
                  {
                    label: t('Selected by Placement'),
                    getter: r =>
                      r.chosen === undefined ? t('Unknown') : r.chosen ? t('Yes') : t('No'),
                  },
                  { label: t('Cluster Sets'), getter: r => r.memberships.join(', ') || '-' },
                  { label: t('Bound'), getter: r => r.bound.join(', ') || '-' },
                  {
                    label: t('Candidate'),
                    getter: r => (proposed ? t(r.before) + ' → ' + t(r.after) : t(r.after)),
                  },
                  { label: proposed ? t('Proposed checks') : t('Current checks'), datum: 'reason' },
                ]}
              />
            </>
          );
        }}
      </ResourceListState>
    </>
  );
}
