import { clusterGroup, list, policyGroup } from '../map/resources';

interface Binding {
  name: string;
  fields: Record<string, any>;
}
interface SetSpec {
  name: string;
  spec: Record<string, any>;
}
export function distribution(
  bindings: Binding[],
  sets: SetSpec[],
  decisions: Map<string, Set<string>>,
  disabled = new Set<string>()
) {
  const routes = bindings.flatMap(({ name, fields }) => {
    const ref = fields.placementRef;
    const targets =
      ref?.apiGroup === clusterGroup && ref.kind === 'Placement'
        ? decisions.get(ref.name)
        : undefined;
    return list(fields.subjects)
      .filter(s => s.apiGroup === policyGroup)
      .flatMap(s => {
        const set = s.kind === 'PolicySet' ? sets.find(p => p.name === s.name) : undefined;
        const policies = s.kind === 'Policy' ? [s.name] : list<string>(set?.spec?.policies);
        return policies
          .filter(p => typeof p === 'string')
          .map(policy => {
            const rules = list(set?.spec?.exclusions).filter(e => e.policyName === policy);
            const excluded = new Set(rules.flatMap(e => list<string>(e.clusterNames)));
            return {
              name,
              policy,
              set: set?.name,
              placement: typeof ref?.name === 'string' ? ref.name : '',
              known: !!targets,
              restricted: fields.subFilter === 'restricted',
              enforce:
                String(fields.bindingOverrides?.remediationAction).toLowerCase() === 'enforce',
              excluded: [...(targets ?? [])].filter(n => excluded.has(n)),
              selected: [...(targets ?? [])].filter(n => !excluded.has(n)),
            };
          });
      });
  });
  const effective = new Map<string, Map<string, string[]>>();
  for (const row of routes) {
    if (row.restricted || disabled.has(row.policy)) continue;
    const clusters = effective.get(row.policy) ?? new Map<string, string[]>();
    for (const name of row.selected) clusters.set(name, [...(clusters.get(name) ?? []), row.name]);
    effective.set(row.policy, clusters);
  }
  return routes.map(row => {
    const targets = effective.get(row.policy);
    return {
      ...row,
      disabled: disabled.has(row.policy),
      targets: [...(targets?.keys() ?? [])],
      overrides: row.enforce ? row.selected.filter(name => targets?.has(name)) : [],
      retained: row.excluded
        .filter(n => targets?.has(n))
        .map(n => ({ name: n, bindings: targets!.get(n)! })),
    };
  });
}

type Routes = ReturnType<typeof distribution>;

/** Targets of a policy, or undefined while a placement that can add clusters is unresolved. */
export function knownTargets(rows: Routes, policy: string) {
  const routes = rows.filter(row => row.policy === policy && !row.restricted);
  if (routes.some(r => !r.known && !r.disabled)) return;
  return routes[0]?.targets ?? [];
}

export function policyDelta(policy: string, before: Routes, after: Routes) {
  const previous = knownTargets(before, policy);
  const next = knownTargets(after, policy);
  if (!previous || !next) return;
  return {
    policy,
    added: next.filter(n => !previous.includes(n)),
    removed: previous.filter(n => !next.includes(n)),
  };
}

type PolicySpec = { disabled?: boolean; remediationAction?: string };

// A restricted binding can change enforcement without contributing any new targets.
export function enforcementChanges(
  policy: string,
  before: Routes,
  after: Routes,
  current: PolicySpec,
  proposed: PolicySpec
) {
  function modes(routes: Routes, spec: PolicySpec) {
    const paths = routes.filter(r => r.policy === policy);
    const modes = new Map<string, string>();
    if (spec.disabled) return modes;
    if (paths.some(r => !r.known && (!r.restricted || r.enforce))) return;
    const overrides = new Set(paths.flatMap(r => r.overrides));
    for (const cluster of paths[0]?.targets ?? []) {
      modes.set(
        cluster,
        overrides.has(cluster)
          ? 'enforce'
          : spec.remediationAction
          ? String(spec.remediationAction).toLowerCase()
          : 'Template default'
      );
    }
    return modes;
  }
  const old = modes(before, current);
  const next = modes(after, proposed);
  if (!old || !next) return;
  return [...new Set([...old.keys(), ...next.keys()])]
    .filter(cluster => old.get(cluster) !== next.get(cluster))
    .map(cluster => ({
      policy,
      cluster,
      from: old.get(cluster) ?? 'Not distributed',
      to: next.get(cluster) ?? 'Not distributed',
    }));
}
