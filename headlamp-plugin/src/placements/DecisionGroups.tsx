import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { dequal as equal } from 'dequal/lite';
import { list, ResourceObject } from '../map/resources';
import type { ManagedCluster } from '../resources';
import { selectorMismatches, validGroupLimit } from './selection';
type Spec = Record<string, any>;

export function decisionGroups(
  spec: Spec,
  members: ResourceObject[],
  scores?: Map<string, number>
) {
  const strategy = spec.decisionStrategy?.groupStrategy;
  const limit = strategy?.clustersPerDecisionGroup ?? '100%';
  if (!validGroupLimit(limit)) return;
  const size =
    typeof limit === 'number' ? limit : Math.ceil((parseInt(limit, 10) * members.length) / 100);
  const rules = strategy?.decisionGroups ?? [];
  if (
    !Array.isArray(rules) ||
    rules.some(r => !r || (typeof r.groupName !== 'string' && r.groupName !== undefined))
  )
    return;
  const byScore =
    spec.sortBy === 'Score' &&
    members.every(m => scores?.has(m.metadata.name)) &&
    members.some(m => Number.isFinite(scores?.get(m.metadata.name)));
  const groups: { index: number; name: string; clusters: string[] }[] = [];
  const remaining = new Map(members.map(m => [m.metadata.name, m]));
  // Each cluster goes to the first matching rule. Split each match and the remaining pool separately.
  for (const rule of [...rules, {}]) {
    const selector = rule.groupClusterSelector ?? {};
    const names: string[] = [];
    for (const [name, member] of remaining) {
      if (selectorMismatches(member, selector).length) continue;
      names.push(name);
      remaining.delete(name);
    }
    names.sort(
      (a, b) =>
        (byScore ? (scores.get(b) ?? 0) - (scores.get(a) ?? 0) : 0) || (a < b ? -1 : a > b ? 1 : 0)
    );
    for (let start = 0; start < names.length; start += size) {
      groups.push({
        index: groups.length,
        name: rule.groupName || '',
        clusters: names.slice(start, start + size),
      });
    }
  }
  if (!groups.length) groups.push({ index: 0, name: '', clusters: [] });
  return { groups, limit, byScore };
}

export function DecisionGroups({
  spec,
  proposed,
  selected,
  scores,
  members,
  predicted,
  candidates,
}: {
  spec: Spec;
  proposed?: Spec;
  selected?: Set<string>;
  scores?: Map<string, number>;
  members: ManagedCluster[];
  predicted?: { targets: string[]; ranked: { clusterName: string; score: number }[] };
  candidates: { name: string; after: string }[];
}) {
  const { t } = useTranslation();
  const next = proposed ?? spec;
  if (!next.decisionStrategy?.groupStrategy && !spec.decisionStrategy?.groupStrategy) return null;
  const sameSelection =
    !proposed ||
    [
      'clusterSets',
      'numberOfClusters',
      'predicates',
      'prioritizerPolicy',
      'tolerations',
      'spreadPolicy',
    ].every(key => equal(spec[key], next[key]));
  const useCurrent = selected && sameSelection;
  const eligible = new Set(candidates.filter(c => c.after === 'Candidate').map(c => c.name));
  const names = predicted
    ? new Set(predicted.targets)
    : next.numberOfClusters === 0
    ? new Set<string>()
    : useCurrent
    ? selected
    : eligible;
  const inputs = members.filter(m => names.has(m.metadata.name)).map(m => m.jsonData);
  const uncertain =
    inputs.length !== names.size ||
    (!predicted &&
      !useCurrent &&
      next.numberOfClusters !== 0 &&
      (candidates.some(c => c.after === 'Unknown') || next.numberOfClusters < eligible.size));
  const preview = decisionGroups(
    next,
    inputs,
    predicted
      ? new Map(predicted.ranked.map(r => [r.clusterName, r.score]))
      : sameSelection
      ? scores
      : undefined
  );
  const prior =
    selected &&
    decisionGroups(
      spec,
      members.filter(m => selected.has(m.metadata.name)).map(m => m.jsonData),
      scores
    );
  const groupOf = (g: { index: number; name: string }) => '#' + g.index + ' ' + g.name;
  const moves =
    !uncertain &&
    prior &&
    preview &&
    (spec.sortBy !== 'Score' || prior.byScore) &&
    (next.sortBy !== 'Score' || preview.byScore)
      ? preview.groups.flatMap(g =>
          g.clusters.flatMap(c => {
            const old = prior.groups.find(x => x.clusters.includes(c));
            return old && groupOf(old) !== groupOf(g)
              ? [c + ' · ' + groupOf(old) + ' → ' + groupOf(g)]
              : [];
          })
        )
      : [];
  const rules = list(next.decisionStrategy?.groupStrategy?.decisionGroups);
  return (
    <>
      <h4>{t('Decision group preview')}</h4>
      {rules.map((r, i) => (
        <p key={i}>
          {i + 1}. {String(r.groupName || '-')} ·{' '}
          <code>{JSON.stringify(r.groupClusterSelector ?? {})}</code>
        </p>
      ))}
      {!preview ? (
        <p>{t('Check the decision group names and cluster limit.')}</p>
      ) : (
        <>
          <p>
            {t('Clusters per decision group')} · {preview.limit} ·{' '}
            {predicted
              ? t('Predicted targets')
              : useCurrent
              ? t('Currently selected')
              : t('Candidates')}
          </p>
          {!!moves.length && (
            <p>
              {t('Decision group changes')} · {moves.join(', ')}
            </p>
          )}
          {uncertain ? (
            <p>{t('Group membership depends on missing reports, CEL or ranking.')}</p>
          ) : (
            <>
              {next.sortBy === 'Score' && !preview.byScore && (
                <p>{t('Scores are incomplete. This estimate uses cluster name order.')}</p>
              )}
              <SimpleTable
                data={preview.groups}
                columns={[
                  {
                    label: t('Decision Group'),
                    getter: r => '#' + r.index + (r.name ? ' · ' + r.name : ''),
                  },
                  {
                    label: t('Clusters'),
                    getter: r => r.clusters.join(', ') || t('No clusters selected.'),
                  },
                ]}
              />
            </>
          )}
        </>
      )}
    </>
  );
}
