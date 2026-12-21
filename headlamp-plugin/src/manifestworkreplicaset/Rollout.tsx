import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SectionBox, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import { dequal as equal } from 'dequal/lite';
import { stringify } from 'yaml';
import { YamlDiff } from '../common/ChangePreview';
import { durationMs } from '../common/duration';
import { Expandable } from '../common/Expandable';
import ManagedClusterLink from '../common/ManagedClusterLink';
import { namespaceAllowed } from '../common/namespaces';
import { ResourceListState } from '../common/ResourceState';
import StatusLabel from '../common/StatusLabel';
import { useNow } from '../common/useNow';
import { workCondition, workIssue, workState } from '../manifestwork/status';
import { WorkStateLabel } from '../manifestwork/WorkStateLabel';
import { decisionGroupIndexLabel, decisionGroupNameLabel, placementLabel } from '../map/resources';
import { useDecisionReports } from '../placements/reports';
import { targetsByPlacement } from '../placements/selection';
import {
  ManifestWork,
  ManifestWorkReplicaSet,
  Placement,
  PlacementDecision,
  RolloutStrategy,
} from '../resources';
import { workPlacementLabel } from './owner';

function settings(strategy?: RolloutStrategy) {
  if (strategy?.type === 'Progressive') return strategy.progressive;
  if (strategy?.type === 'ProgressivePerGroup') return strategy.progressivePerGroup;
  return strategy?.all;
}
export function Strategy({ strategy }: { strategy?: RolloutStrategy }) {
  const { t } = useTranslation();
  const config = settings(strategy);
  const required =
    config?.mandatoryDecisionGroups?.map(
      group => group.groupName || '#' + (group.groupIndex ?? 0)
    ) ?? [];
  return (
    <>
      <strong>{strategy?.type || 'All'}</strong>
      {!!required.length && (
        <div>
          {t('Canary groups')} · {required.join(', ')}
        </div>
      )}
      {config?.maxConcurrency !== undefined && (
        <div>
          {t('Concurrency')} · {config.maxConcurrency}
        </div>
      )}
      {strategy?.type && strategy.type !== 'All' && (
        <div>
          {t('Max failures')} · {config?.maxFailures ?? 0} / {t('Minimum success time')} ·{' '}
          {config?.minSuccessTime || '0s'}
        </div>
      )}
      <div>
        {t('Deadline')} ·{' '}
        {config?.progressDeadline && config.progressDeadline !== 'None'
          ? config.progressDeadline
          : t('None')}
      </div>
    </>
  );
}

// The hub writes Go zero values for omitted Work options (e.g. core group, rule
// message, SSA force). Keep explicit numeric zeroes such as a zero deletion TTL.
function comparableOptions(value: unknown): unknown {
  if (value === null || value === undefined || value === '' || value === false) return undefined;
  if (Array.isArray(value)) return value.length ? value.map(comparableOptions) : undefined;
  if (typeof value !== 'object') return value;
  const options: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    const normalized = comparableOptions(field);
    if (normalized !== undefined) options[key] = normalized;
  }
  return options;
}

// The applier ignores creation timestamps. All other values in raw manifests
// (including false, empty strings and empty lists) are significant.
function comparableSpec(spec?: Record<string, any>) {
  if (!spec) return;
  const { workload, ...options } = spec;
  const manifests = (workload?.manifests ?? []).map((m: Record<string, any>) => {
    const template = m.spec?.template;
    const withoutTime = (metadata: Record<string, any>) => ({
      ...metadata,
      creationTimestamp: undefined,
    });
    return {
      ...m,
      metadata: withoutTime(m.metadata),
      spec: template?.metadata
        ? { ...m.spec, template: { ...template, metadata: withoutTime(template.metadata) } }
        : m.spec,
    };
  });
  return { options: comparableOptions(options), manifests };
}

function timing(
  work: ManifestWork | undefined,
  strategy: RolloutStrategy | undefined,
  now: number
) {
  if (!work) return;
  const data = work.jsonData;
  const progress = workCondition(data, 'Progressing');
  const degraded = workCondition(data, 'Degraded');
  if (
    !progress ||
    workCondition(data, 'Applied')?.status !== 'True' ||
    (!degraded && data.status?.conditions?.some(c => c.type === 'Degraded'))
  )
    return;
  const failed = progress.status === 'True' && degraded?.status === 'True';
  const success = progress.status === 'False';
  const config = settings(strategy);
  const since = Date.parse((failed ? degraded : progress).lastTransitionTime);
  const interval = success
    ? strategy?.type === 'Progressive' || strategy?.type === 'ProgressivePerGroup'
      ? durationMs(config?.minSuccessTime)
      : undefined
    : durationMs(config?.progressDeadline);
  const end = interval === undefined ? NaN : since + interval;
  const until = Number.isFinite(new Date(end).getTime()) ? new Date(end).toISOString() : undefined;
  const timeout = !success && !!until && now >= end;
  const soaking = success && !!until && now < end;
  return {
    timeout,
    failed: failed || timeout,
    ready: success && !soaking,
    until,
    reason: timeout
      ? 'Progress deadline exceeded'
      : soaking
      ? 'Minimum success time until'
      : failed
      ? 'Degraded'
      : !success && until
      ? 'Progress deadline'
      : undefined,
  };
}

// The SDK rounds percentages up and falls back to the default for out-of-range sizes.
function rolloutSize(value: string | number | undefined, total: number, fallback: number) {
  const count =
    typeof value === 'string' && value.endsWith('%')
      ? Math.ceil((parseFloat(value) * total) / 100)
      : Number(value);
  return count > 0 && count <= total ? count : fallback;
}

export function missingPlacements(replicaSet: ManifestWorkReplicaSet, placements: Placement[]) {
  const present = new Set(
    placements
      .filter(
        p =>
          p.cluster === replicaSet.cluster && p.metadata.namespace === replicaSet.metadata.namespace
      )
      .map(p => p.metadata.name)
  );
  return new Set(replicaSet.placementRefs.map(ref => ref.name).filter(name => !present.has(name)));
}

export function rolloutRows(
  replicaSet: Pick<ManifestWorkReplicaSet, 'placementRefs' | 'jsonData'>,
  works: ManifestWork[],
  decisions: PlacementDecision[],
  now = Date.now(),
  allowedNamespaces: string[] = [],
  missing = new Set<string>()
) {
  const template = comparableSpec(replicaSet.jsonData.spec?.manifestWorkTemplate);
  const refs = new Map(replicaSet.placementRefs.map(p => [p.name, p]));
  const workByTarget = new Map<string, ManifestWork>();
  // The controller preserves Works of missing refs and skips overlapping new targets.
  const retained = new Map<string, ManifestWork[]>();
  for (const work of works) {
    const { labels, namespace, creationTimestamp, name, deletionTimestamp } = work.metadata;
    const placement = labels?.[workPlacementLabel];
    if (!placement || deletionTimestamp) continue;
    if (missing.has(placement)) {
      if (!retained.has(namespace)) retained.set(namespace, []);
      retained.get(namespace).push(work);
      continue;
    }
    const key = placement + '/' + namespace;
    const old = workByTarget.get(key)?.metadata;
    if (
      !old ||
      creationTimestamp < old.creationTimestamp ||
      (creationTimestamp === old.creationTimestamp && name < old.name)
    )
      workByTarget.set(key, work);
  }
  for (const group of retained.values())
    group.sort((a, b) => a.metadata.name.localeCompare(b.metadata.name));
  // Only Placements whose decision objects are all reported have targets.
  const targets = targetsByPlacement(decisions);
  // The SDK cannot load a decision group when even one shard lacks a numeric index.
  const invalidGroups = new Set(
    decisions
      .filter(d => {
        const index = d.metadata.labels?.[decisionGroupIndexLabel];
        return !index || !/^(0|[1-9][0-9]*)$/.test(index) || Number(index) > 2147483647;
      })
      .map(d => d.metadata.labels?.[placementLabel])
  );
  const rows = decisions.flatMap(decision => {
    const labels = decision.metadata.labels;
    const placement = labels?.[placementLabel];
    if (!targets.has(placement) || !refs.has(placement)) return [];
    const group = labels?.[decisionGroupNameLabel];
    const index = labels?.[decisionGroupIndexLabel];
    const strategy = refs.get(placement)?.rolloutStrategy;
    const canary =
      !invalidGroups.has(placement) &&
      settings(strategy)?.mandatoryDecisionGroups?.some(g =>
        g.groupName ? g.groupName === group : String(g.groupIndex ?? 0) === index
      );
    return decision.decisions.map(({ clusterName }) => {
      const work = workByTarget.get(placement + '/' + clusterName);
      const retainedWorks = work ? undefined : retained.get(clusterName);
      const different = work && template && !equal(template, comparableSpec(work.jsonData.spec));
      const state = work && (different ? 'Pending' : workState(work.jsonData));
      const condition = work && workIssue(work.jsonData);
      return {
        placement,
        clusterName,
        group: [index !== undefined ? '#' + index : '', group].filter(Boolean).join(' · ') || '-',
        groupName: group,
        canary,
        index: index === undefined ? undefined : Number(index),
        timing: timing(different ? undefined : work, strategy, now),
        retainedWorks,
        wait: invalidGroups.has(placement)
          ? 'Missing or invalid decision group index'
          : retainedWorks
          ? 'Retained Work from missing Placement'
          : '',
        next: false,
        remainingFailures: undefined as number | undefined,
        canaryOrder: undefined as number | undefined,
        work,
        state,
        different,
        reason: retainedWorks
          ? [...new Set(retainedWorks.map(w => w.metadata.labels[workPlacementLabel]))].join(', ')
          : [condition?.reason, condition?.message].filter(Boolean).join(' · ') || '-',
      };
    });
  });
  for (const ref of refs.values()) {
    if (invalidGroups.has(ref.name)) continue;
    const strategy = ref.rolloutStrategy;
    if (strategy?.type !== 'Progressive' && strategy?.type !== 'ProgressivePerGroup') continue;
    const selected = rows.filter(r => r.placement === ref.name);
    const groups = new Map<string, typeof rows>();
    for (const row of selected) {
      const key = strategy.type === 'ProgressivePerGroup' || row.canary ? row.group : 'all';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    // An invisible in-flight Work could consume a slot or exhaust the failure allowance.
    if (selected.some(r => !namespaceAllowed(allowedNamespaces, r.clusterName))) {
      for (const row of selected)
        if (!row.retainedWorks)
          row.wait = 'Rollout estimate unavailable outside visible namespaces';
      continue;
    }
    const ordered = [...groups.values()].sort(
      (a, b) =>
        Number(!!b[0].canary) - Number(!!a[0].canary) || (a[0].index ?? 0) - (b[0].index ?? 0)
    );
    let priorWait = '';
    let canaryOrder = 0;
    for (const group of ordered) {
      const canary = group[0].canary;
      if (canary) canaryOrder++;
      const config = settings(strategy);
      const progressive = strategy.type === 'Progressive' && !canary;
      // Progressive computes maxFailures before removing the mandatory groups.
      const limit = canary
        ? 0
        : rolloutSize(config?.maxFailures, progressive ? selected.length : group.length, 0);
      const failures = group.filter(r => r.timing?.failed).length;
      const blocked = failures > limit;
      const size = progressive
        ? rolloutSize(config?.maxConcurrency, group.length, group.length)
        : group.length;
      // The SDK visits existing matching templates in name order, including retries
      // and in-flight works, before considering new targets and changed templates.
      let slots = size;
      let failuresSeen = 0;
      const existing = (row: (typeof group)[number]) => !!row.work && !row.different;
      const queue = [...group].sort(
        (a, b) =>
          Number(existing(b)) - Number(existing(a)) ||
          (a.clusterName < b.clusterName ? -1 : a.clusterName > b.clusterName ? 1 : 0)
      );
      for (const row of queue) {
        if (row.retainedWorks) continue;
        row.remainingFailures = Math.max(0, limit - failures);
        if (canary) row.canaryOrder = canaryOrder;
        if (row.timing?.ready) continue;
        // Per-group rollouts enqueue the whole current group before checking the
        // threshold. Progressive stops accepting new targets as it visits failures.
        if (row.timing?.failed) failuresSeen++;
        if (row.timing && !row.timing.timeout) slots--;
        if (priorWait) row.wait = priorWait;
        else if ((row.timing?.failed && blocked) || (progressive && failuresSeen > limit))
          row.wait = canary ? 'Canary failed' : 'Max failures exceeded';
        else if (!row.timing) {
          if (slots > 0) {
            row.next = true;
            slots--;
          } else row.wait = 'Waiting for concurrency';
        }
      }
      if (!priorWait) {
        if (blocked) priorWait = canary ? 'Canary failed' : 'Max failures exceeded';
        else if (group.some(r => !r.retainedWorks && !r.timing?.ready && !r.timing?.failed))
          priorWait = canary ? 'Waiting for canary' : 'Waiting for previous group';
      }
    }
  }
  return rows;
}

export function RolloutPreview({
  placements,
  draft,
  decisions,
}: {
  draft: Record<string, any>;
  placements: Placement[];
  decisions: PlacementDecision[];
}) {
  const { t } = useTranslation();
  const refs: ManifestWorkReplicaSet['placementRefs'] = draft.placementRefs;
  const rows = rolloutRows({ placementRefs: refs, jsonData: { spec: draft } }, [], decisions);
  return (
    <Expandable title={t('Initial rollout estimate')}>
      {refs.map(ref => {
        const selected = rows.filter(r => r.placement === ref.name);
        const mandatory = settings(ref.rolloutStrategy)?.mandatoryDecisionGroups ?? [];
        const placement = placements.find(p => p.metadata.name === ref.name);
        const reported = placement?.jsonData.status?.decisionGroups;
        const defined = placement?.jsonData.spec?.decisionStrategy?.groupStrategy?.decisionGroups;
        const unmatched = mandatory.filter(
          g =>
            !selected.some(r =>
              g.groupName
                ? r.index !== undefined && r.groupName === g.groupName
                : r.index === (g.groupIndex ?? 0)
            )
        );
        const all = !ref.rolloutStrategy?.type || ref.rolloutStrategy.type === 'All';
        const firstWave = (r: (typeof selected)[number]) => !r.wait && (all || r.next);
        return (
          <div key={ref.name}>
            <strong>{ref.name}</strong> · <Strategy strategy={ref.rolloutStrategy} />
            {!!unmatched.length && (
              <Alert severity="warning">
                {t('No selected members in mandatory groups')} ·{' '}
                {unmatched
                  .map(g => {
                    const label = g.groupName || '#' + (g.groupIndex ?? 0);
                    const found = reported?.find(r =>
                      g.groupName
                        ? r.decisionGroupName === g.groupName
                        : (r.decisionGroupIndex ?? 0) === (g.groupIndex ?? 0)
                    );
                    const empty =
                      found?.clusterCount === 0 ||
                      (g.groupName &&
                        defined?.some(r => r.groupName === g.groupName) &&
                        Array.isArray(reported) &&
                        !found);
                    return (
                      label +
                      ' · ' +
                      (empty
                        ? t('Empty group')
                        : !Array.isArray(reported) || found
                        ? t('No report')
                        : t('Missing'))
                    );
                  })
                  .join(', ')}
              </Alert>
            )}
            <p>
              {t('First wave')} · {selected.filter(firstWave).length} / {selected.length}
            </p>
            <SimpleTable
              data={selected}
              columns={[
                { label: t('Cluster'), datum: 'clusterName' },
                {
                  label: t('Decision Group'),
                  getter: r =>
                    r.group +
                    (r.canary ? ' · ' + t('Canary') : '') +
                    ' · ' +
                    selected.filter(x => x.group === r.group).length,
                },
                {
                  label: t('First wave'),
                  getter: r => (r.wait ? t(r.wait) : firstWave(r) ? t('Yes') : t('Pending')),
                },
                { label: t('Max failures'), getter: r => r.remainingFailures ?? '-' },
              ]}
            />
          </div>
        );
      })}
    </Expandable>
  );
}

// A component, so that closed rows do not serialize their specs.
function TemplateDiff({ work, template }: { work: ManifestWork; template: unknown }) {
  return <YamlDiff before={stringify(work.jsonData.spec)} after={stringify(template)} />;
}

export function Rollout({
  replicaSet,
  works,
}: {
  replicaSet: ManifestWorkReplicaSet;
  works: ManifestWork[];
}) {
  const { t } = useTranslation();
  const decisions = useDecisionReports(replicaSet.cluster, replicaSet.metadata.namespace);
  const now = useNow();
  const allowed = K8s.cluster.getAllowedNamespaces(replicaSet.cluster);
  const missing = decisions.placements && missingPlacements(replicaSet, decisions.placements);
  const rows =
    decisions.items && rolloutRows(replicaSet, works, decisions.items, now, allowed, missing);
  const condition = workCondition(replicaSet.jsonData, 'PlacementRolledOut');
  const pending = decisions.pending.some(p =>
    replicaSet.placementRefs.some(ref => ref.name === p.metadata.name)
  );
  return (
    <SectionBox title={t('Rollout by cluster')}>
      {!!missing?.size && (
        <Alert severity="warning">
          {t('Missing Placements')} · {[...missing].join(', ')}
        </Alert>
      )}
      {pending && !!rows?.length && (
        <Alert severity="info">{t('Waiting for placement decisions')}</Alert>
      )}
      {condition?.status !== 'True' && (
        <p>{[condition?.reason, condition?.message].filter(Boolean).join(' · ')}</p>
      )}
      {rows?.some(r => r.remainingFailures !== undefined || r.wait || r.timing?.reason) && (
        <Alert severity="info">
          {t('Estimated from current work conditions and decision groups.')}
        </Alert>
      )}
      <ResourceListState
        result={{ ...decisions, items: rows }}
        resource={decisions.resource}
        empty={
          pending || missing?.size
            ? t('Waiting for placement decisions')
            : t('No clusters selected.')
        }
      >
        {items => (
          <SimpleTable
            data={items}
            columns={[
              { label: 'Placement', datum: 'placement' },
              {
                label: t('Decision Group'),
                getter: r =>
                  r.group +
                  (r.canary
                    ? ' · ' + t('Canary') + (r.canaryOrder ? ' ' + r.canaryOrder : '')
                    : ''),
              },
              {
                label: t('Cluster'),
                getter: r => <ManagedClusterLink hub={replicaSet.cluster} name={r.clusterName} />,
              },
              {
                label: 'ManifestWork',
                getter: r => {
                  const related = r.work ? [r.work] : r.retainedWorks;
                  return (
                    related?.map(work => (
                      <div key={work.metadata.name}>
                        <Link kubeObject={work}>{work.metadata.name}</Link>
                        {r.different && (
                          <Expandable title={t('Compare with template')}>
                            <TemplateDiff
                              work={work}
                              template={replicaSet.jsonData.spec?.manifestWorkTemplate}
                            />
                          </Expandable>
                        )}
                        {r.work &&
                          works
                            .filter(
                              other =>
                                other !== work &&
                                !other.metadata.deletionTimestamp &&
                                other.metadata.namespace === r.clusterName &&
                                other.metadata.labels?.[workPlacementLabel] === r.placement
                            )
                            .map(other => (
                              <p key={other.metadata.name}>
                                {t('Duplicate Work · oldest used for progress')} ·{' '}
                                <Link kubeObject={other}>{other.metadata.name}</Link>
                              </p>
                            ))}
                      </div>
                    )) ?? '-'
                  );
                },
              },
              {
                label: t('Work status'),
                getter: r =>
                  r.retainedWorks ? (
                    t('Skipped')
                  ) : r.state ? (
                    <WorkStateLabel state={r.state} />
                  ) : (
                    t('No visible work')
                  ),
              },
              {
                label: t('Remaining failures allowed'),
                getter: r => r.remainingFailures ?? '-',
              },
              {
                label: t('Reason'),
                getter: r => (
                  <>
                    {r.next && <div>{t('Next rollout candidate')}</div>}
                    {r.wait && (
                      <div>
                        <StatusLabel
                          status={
                            r.wait === 'Canary failed' || r.wait === 'Max failures exceeded'
                              ? 'error'
                              : 'warning'
                          }
                        >
                          {t(r.wait)}
                        </StatusLabel>
                      </div>
                    )}
                    {r.timing?.reason && (
                      <div>
                        <StatusLabel status={r.timing.failed ? 'error' : 'warning'}>
                          {t(r.timing.reason)}
                        </StatusLabel>{' '}
                        {r.timing.until}
                      </div>
                    )}
                    {r.different
                      ? t('Work differs from the template')
                      : r.reason === '-' && (r.next || r.wait || r.timing?.reason)
                      ? null
                      : r.reason}
                  </>
                ),
              },
            ]}
          />
        )}
      </ResourceListState>
    </SectionBox>
  );
}
