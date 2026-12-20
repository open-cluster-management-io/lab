import {
  clusterSetContains,
  list,
  matchesSelector,
  placementLabel,
  ResourceObject,
} from '../map/resources';

/** The clusters each Placement currently selects, according to its PlacementDecisions. */
export function targetsByPlacement(
  decisions: {
    metadata: { labels?: Record<string, string>; deletionTimestamp?: string };
    decisions?: { clusterName: string }[];
  }[],
  empty: { metadata: { name: string } }[] = []
) {
  const targets = new Map<string, Set<string>>();
  for (const p of empty) targets.set(p.metadata.name, new Set());
  const unreported = new Set<string>();
  for (const d of decisions) {
    const name = d.metadata.labels?.[placementLabel];
    if (!name || unreported.has(name)) continue;
    // A Placement can span multiple decision objects. A partial set cannot establish removals.
    if (!Array.isArray(d.decisions) || d.metadata.deletionTimestamp) {
      unreported.add(name);
      targets.delete(name);
      continue;
    }
    const names = targets.get(name) ?? new Set<string>();
    d.decisions.forEach(c => names.add(c.clusterName));
    targets.set(name, names);
  }
  return targets;
}

interface Taint {
  key: string;
  value?: string;
  effect: string;
  timeAdded?: string;
}
export interface Toleration {
  key?: string;
  value?: string;
  effect?: string;
  operator?: string;
  tolerationSeconds?: number;
}

export function validGroupLimit(limit: unknown) {
  return (
    (typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0) ||
    (typeof limit === 'string' && /^(100|[1-9][0-9]?)%$/.test(limit))
  );
}

function validSelector(selector: Record<string, any>) {
  if (!selector || typeof selector !== 'object' || Array.isArray(selector)) return false;
  return [selector.labelSelector, selector.claimSelector].every(s => {
    if (s === undefined) return true;
    const labels = s?.matchLabels === undefined ? {} : s.matchLabels;
    const expressions = s?.matchExpressions === undefined ? [] : s.matchExpressions;
    return (
      !!s &&
      typeof s === 'object' &&
      !Array.isArray(s) &&
      !!labels &&
      typeof labels === 'object' &&
      !Array.isArray(labels) &&
      Object.values(labels).every(v => typeof v === 'string') &&
      Array.isArray(expressions) &&
      expressions.every(e => {
        const values = e?.values === undefined ? [] : e.values;
        return (
          typeof e?.key === 'string' &&
          !!e.key.trim() &&
          Array.isArray(values) &&
          values.every((v: unknown) => typeof v === 'string') &&
          (['In', 'NotIn'].includes(e.operator)
            ? values.length > 0
            : ['Exists', 'DoesNotExist'].includes(e.operator) && values.length === 0)
        );
      })
    );
  });
}

export function placementProblem(spec?: Record<string, any>) {
  if (!spec) return;
  const mapping = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
  if (
    spec.clusterSets !== undefined &&
    (!Array.isArray(spec.clusterSets) ||
      spec.clusterSets.some(n => typeof n !== 'string' || !n.trim()))
  )
    return 'clusterSets must be a list of names.';
  for (const key of ['prioritizerPolicy', 'decisionStrategy'])
    if (spec[key] !== undefined && !mapping(spec[key]))
      return key === 'prioritizerPolicy'
        ? 'prioritizerPolicy must be a mapping.'
        : 'decisionStrategy must be a mapping.';
  if (
    spec.decisionStrategy?.groupStrategy !== undefined &&
    !mapping(spec.decisionStrategy.groupStrategy)
  )
    return 'decisionStrategy.groupStrategy must be a mapping.';
  const problem = tolerationProblem(spec);
  if (problem) return problem;
  const count = spec.numberOfClusters;
  if (count !== undefined && (!Number.isInteger(count) || count < 0 || count > 2147483647))
    return 'Invalid number of clusters.';
  if (
    spec.predicates !== undefined &&
    (!Array.isArray(spec.predicates) ||
      spec.predicates.some(
        p =>
          !p ||
          typeof p !== 'object' ||
          Array.isArray(p) ||
          (p.requiredClusterSelector !== undefined && !validSelector(p.requiredClusterSelector))
      ))
  )
    return 'Check predicates[].requiredClusterSelector and matchExpressions. In and NotIn require values. Exists and DoesNotExist forbid values.';
  const group = spec.decisionStrategy?.groupStrategy;
  if (
    group &&
    (!validGroupLimit(
      group.clustersPerDecisionGroup === undefined ? '100%' : group.clustersPerDecisionGroup
    ) ||
      (group.decisionGroups !== undefined && !Array.isArray(group.decisionGroups)) ||
      group.decisionGroups?.some(
        g =>
          !mapping(g) ||
          (g.groupName !== undefined && typeof g.groupName !== 'string') ||
          (g.groupClusterSelector !== undefined && !validSelector(g.groupClusterSelector))
      ))
  )
    return 'Check decisionStrategy.groupStrategy.decisionGroups and clustersPerDecisionGroup.';
  if (
    spec.prioritizerPolicy?.mode !== undefined &&
    !['', 'Additive', 'Exact'].includes(spec.prioritizerPolicy.mode)
  )
    return 'Use Additive or Exact for prioritizerPolicy.mode.';
  const configs = spec.prioritizerPolicy?.configurations;
  if (configs === undefined) return;
  if (!Array.isArray(configs)) return 'Provide a list of prioritizer configurations.';
  for (const config of configs) {
    const coordinate = config?.scoreCoordinate;
    if (!coordinate) return 'Specify scoreCoordinate for each prioritizer.';
    const weight = config.weight === undefined ? 1 : config.weight;
    if (!Number.isInteger(weight) || weight < -10 || weight > 10)
      return 'Specify an integer weight between -10 and 10.';
    if (!weight) continue;
    if (coordinate.type === 'AddOn') {
      const { resourceName, scoreName } = coordinate.addOn ?? {};
      if (![resourceName, scoreName].every(v => typeof v === 'string' && v.trim()))
        return 'Specify both resourceName and scoreName for an AddOn prioritizer.';
    } else if (
      (coordinate.type ?? 'BuiltIn') !== 'BuiltIn' ||
      !['Balance', 'Steady', 'ResourceAllocatableCPU', 'ResourceAllocatableMemory'].includes(
        coordinate.builtIn
      )
    ) {
      return 'Use Balance, Steady, ResourceAllocatableCPU or ResourceAllocatableMemory for a built-in prioritizer.';
    }
  }
}

function tolerationProblem(spec: Record<string, any>) {
  if (spec?.tolerations === undefined) return;
  if (!Array.isArray(spec.tolerations)) return 'Provide a list of tolerations.';
  for (const rule of spec.tolerations) {
    if (
      !rule ||
      typeof rule !== 'object' ||
      Array.isArray(rule) ||
      [rule.key, rule.value].some(v => v !== undefined && typeof v !== 'string')
    )
      return 'Check tolerations[].key and tolerations[].value.';
    if (rule.operator && !['Equal', 'Exists'].includes(rule.operator))
      return 'Use Equal or Exists for the toleration operator.';
    if (rule.effect && !['NoSelect', 'NoSelectIfNew', 'PreferNoSelect'].includes(rule.effect))
      return 'Use NoSelect, NoSelectIfNew or PreferNoSelect for the toleration effect.';
    if (rule.tolerationSeconds !== undefined && !Number.isSafeInteger(rule.tolerationSeconds))
      return 'Specify tolerationSeconds as an integer.';
    if (!rule.key && rule.operator !== 'Exists')
      return 'A toleration without a key requires the Exists operator.';
    if (rule.operator === 'Exists' && rule.value)
      return 'A toleration with the Exists operator must have an empty value.';
  }
}

function tolerates(taint: Taint, rule: Toleration, now: number) {
  if (rule.effect && rule.effect !== taint.effect) return false;
  if (rule.key && rule.key !== taint.key) return false;
  if (rule.operator !== 'Exists' && (rule.value ?? '') !== (taint.value ?? '')) return false;
  if (rule.tolerationSeconds === undefined) return true;
  const start = Date.parse(taint.timeAdded ?? '');
  return Number.isFinite(start) ? now < start + rule.tolerationSeconds * 1000 : undefined;
}

export function eligibility(check: ReturnType<typeof selectionChecks>) {
  if (check.problem) return 'Unknown';
  if (check.deleting || !check.eligible.length || check.failures.length || check.blocked.length)
    return 'Excluded';
  return check.unresolved || check.unknown.length ? 'Unknown' : 'Candidate';
}

/** The parts of a cluster selector that this cluster does not match. */
export function selectorMismatches(member: ResourceObject, selector: Record<string, any>) {
  const claims = Object.fromEntries(list(member.status?.clusterClaims).map(c => [c.name, c.value]));
  const missing: string[] = [];
  if (!matchesSelector(member.metadata.labels ?? {}, selector.labelSelector ?? {}))
    missing.push('Labels');
  if (!matchesSelector(claims, selector.claimSelector ?? {})) missing.push('Cluster Claims');
  return missing;
}

/** Explain observable eligibility checks. Only PlacementDecision records the scheduler's choice. */
export function selectionChecks(
  spec: Record<string, any>,
  member: ResourceObject,
  sets: ResourceObject[],
  bindings: Set<string>,
  selected: boolean | undefined,
  now: number
) {
  const memberships = sets
    .filter(set => !set.metadata.deletionTimestamp && clusterSetContains(set, member))
    .map(s => s.metadata.name);
  const bound = memberships.filter(name => bindings.has(name));
  const eligible = bound.filter(
    name => !spec.clusterSets?.length || list<string>(spec.clusterSets).includes(name)
  );
  const predicates = list(spec.predicates).map(p => {
    const selector = p.requiredClusterSelector ?? {};
    return {
      missing: selectorMismatches(member, selector),
      cel: !!selector.celSelector?.celExpressions?.length,
    };
  });
  const matching = predicates.filter(p => !p.missing.length);
  const failures = matching.length ? [] : predicates.map(p => p.missing);
  const unresolved = matching.length > 0 && matching.every(p => p.cel);
  const expirations: string[] = [];
  const blocked: string[] = [];
  const unknown: string[] = [];
  for (const taint of list<Taint>(member.spec?.taints)) {
    if (taint.effect === 'PreferNoSelect' || (taint.effect === 'NoSelectIfNew' && selected))
      continue;
    const rules = list<Toleration>(spec.tolerations);
    const matches = rules.map(t => tolerates(taint, t, now));
    if (matches.includes(true)) {
      const seconds = Math.max(
        ...rules.filter((_, i) => matches[i] === true).map(r => r.tolerationSeconds ?? Infinity)
      );
      const end = new Date(Date.parse(taint.timeAdded ?? '') + seconds * 1000);
      if (Number.isFinite(end.getTime())) expirations.push(taint.key + ' · ' + end.toISOString());
      continue;
    }
    const pending =
      matches.includes(undefined) || (taint.effect === 'NoSelectIfNew' && selected === undefined);
    (pending ? unknown : blocked).push(taint.key + '=' + (taint.value ?? '') + ':' + taint.effect);
  }
  expirations.sort((a, b) => a.split(' · ')[1].localeCompare(b.split(' · ')[1]));
  return {
    problem: placementProblem(spec),
    deleting: !!member.metadata.deletionTimestamp,
    memberships,
    bound,
    eligible,
    failures,
    unresolved,
    expirations,
    blocked,
    unknown,
  };
}
