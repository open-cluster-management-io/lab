interface Condition {
  type: string;
  status: string;
  observedGeneration?: number;
  lastTransitionTime?: string;
  reason?: string;
  message?: string;
}

export interface ManifestStatus {
  resourceMeta?: { kind?: string; resource?: string; name?: string; namespace?: string };
  conditions?: Condition[];
  statusFeedback?: {
    values?: {
      name: string;
      fieldValue: { integer?: number; boolean?: boolean; string?: string; jsonRaw?: string };
    }[];
  };
}

interface Work {
  metadata?: { generation?: number; deletionTimestamp?: string };
  status?: { conditions?: Condition[]; resourceStatus?: { manifests?: ManifestStatus[] } };
}

/** A controller's earlier report does not describe the spec currently on the hub. */
function isCurrent(work: Work, c: Condition) {
  const generation = work.metadata?.generation;
  return generation === undefined || c.observedGeneration === generation;
}

export function currentConditions(work: Work) {
  return (work.status?.conditions ?? []).filter(c => isCurrent(work, c));
}

export function workCondition(work: Work, type: string) {
  return work.status?.conditions?.find(c => c.type === type && isCurrent(work, c));
}

// Some replica set controllers omit observedGeneration. Show their report as
// unverified, but never use it to confirm a write or show an explicitly stale result.
export function replicaSetReport(work: Work, type: string) {
  const condition = work.status?.conditions?.find(c => c.type === type);
  if (!condition) return;
  const current = isCurrent(work, condition);
  if (current || condition.observedGeneration === undefined) return { condition, current };
}

// A completed work is terminal, even if someone subsequently changes its spec.
export function completed(work: Work) {
  return work.status?.conditions?.find(c => c.type === 'Complete' && c.status === 'True');
}

export function deletionDeadline(work: Work, ttl?: number) {
  const time = Date.parse(completed(work)?.lastTransitionTime ?? '') + (ttl ?? NaN) * 1000;
  if (Number.isFinite(new Date(time).getTime())) return new Date(time).toISOString();
}

export function currentManifest(generation?: number, conditions?: Condition[]) {
  return (
    generation === undefined ||
    !!conditions?.some(c => c.type === 'Applied' && c.observedGeneration === generation)
  );
}

// Rule evaluations carry the Work generation. Availability and feedback can be unversioned.
export function reportedConditions<T extends Condition>(
  generation: number | undefined,
  conditions: T[] = []
) {
  return conditions.filter(
    c => generation === undefined || !c.observedGeneration || c.observedGeneration === generation
  );
}

export function currentManifests(work: Work) {
  const generation = work.metadata?.generation;
  return (work.status?.resourceStatus?.manifests ?? [])
    .filter(row => currentManifest(generation, row.conditions))
    .map(row => {
      const conditions = reportedConditions(generation, row.conditions);
      const feedback = row.conditions?.find(c => c.type === 'StatusFeedbackSynced');
      return {
        ...row,
        conditions,
        statusFeedback: feedback && !conditions.includes(feedback) ? undefined : row.statusFeedback,
      };
    });
}

export function manifestName({ resourceMeta: meta }: ManifestStatus) {
  return [meta?.kind || meta?.resource, meta?.namespace, meta?.name].filter(Boolean).join('/');
}

export function workFeedbackFailures(work: Work) {
  return currentManifests(work).flatMap(row => {
    const failure = row.conditions.find(
      c => c.type === 'StatusFeedbackSynced' && c.status === 'False'
    );
    return failure
      ? [[manifestName(row), failure.reason, failure.message].filter(Boolean).join(' · ')]
      : [];
  });
}

export function manifestSeverity(conditions: Condition[] = []) {
  const result = (type: string) => conditions.find(c => c.type === type)?.status;
  if (
    result('Degraded') === 'True' ||
    result('Applied') === 'False' ||
    result('Available') === 'False'
  )
    return 'error';
  if (
    result('Applied') !== 'True' ||
    result('StatusFeedbackSynced') === 'False' ||
    result('Progressing') === 'True' ||
    conditions.some(c => c.status === 'Unknown')
  )
    return 'warning';
  return 'success';
}

const badWhenTrue = ['Degraded', 'Progressing'];

/** Degraded and Progressing report a problem when True; every other type when not True. */
export function isIssue({ type, status }: Pick<Condition, 'type' | 'status'>) {
  return status !== (badWhenTrue.includes(type) ? 'False' : 'True');
}

/** The first current condition that explains why the work is not healthy. */
export function workIssue(work: Work) {
  if (completed(work)) return;
  return ['Degraded', 'Applied', 'Progressing', 'Available']
    .map(type => workCondition(work, type))
    .find(c => c && isIssue(c));
}

export function workState(work: Work) {
  const condition = (type: string) => workCondition(work, type);
  if (work.metadata?.deletionTimestamp) return 'Deleting';
  if (completed(work)) return 'Complete';
  if (condition('Degraded')?.status === 'True') return 'Degraded';
  if (condition('Applied')?.status === 'False') return 'Not Applied';
  if (condition('Progressing')?.status === 'True') return 'Progressing';
  if (condition('Available')?.status === 'False') return 'Unavailable';
  if (
    condition('Applied')?.status !== 'True' ||
    condition('Available')?.status !== 'True' ||
    badWhenTrue.some(
      type =>
        work.status?.conditions?.some(c => c.type === type) && condition(type)?.status !== 'False'
    )
  )
    return 'Pending';
  return 'Available';
}

export function workSeverity(state: ReturnType<typeof workState>) {
  if (state === 'Available' || state === 'Complete') return 'success';
  if (state === 'Pending' || state === 'Progressing' || state === 'Deleting') return 'warning';
  return 'error';
}
