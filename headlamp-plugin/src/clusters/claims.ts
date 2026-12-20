import { list, matchesSelector } from '../map/resources';
import type {
  ClusterClaim,
  ClusterProperty,
  Klusterlet,
  ManagedCluster,
  Placement,
} from '../resources';
const reservedClaims = new Set([
  'id.k8s.io',
  ...['kubeversion', 'platform', 'product', 'hosting-cluster'].map(
    name => name + '.open-cluster-management.io'
  ),
]);
export const spokeOnlyLabel = 'open-cluster-management.io/spoke-only';

export function claimSourceEnabled(agentSpec: Record<string, any> | undefined, kind: string) {
  if (!agentSpec) return undefined;
  const gate = list(agentSpec.registrationConfiguration?.featureGates).find(
    g => g.feature === kind
  );
  return gate ? gate.mode === 'Enable' : kind === 'ClusterClaim';
}

// Both agent Deployment templates omit --max-custom-cluster-claims for zero.
export function customClaimLimit(config?: { maxCustomClusterClaims?: number }) {
  return config?.maxCustomClusterClaims || 20;
}

export function claimComparison(
  cluster: ManagedCluster,
  claims: ClusterClaim[],
  properties: ClusterProperty[] = [],
  agent?: Klusterlet
) {
  const agentSpec = agent ? agent.jsonData.spec ?? {} : undefined;
  const config = agentSpec?.registrationConfiguration;
  const settings = config?.clusterClaimConfiguration;
  const limit = customClaimLimit(settings);
  const suffixes = list<string>(settings?.reservedClusterClaimSuffixes);
  const reported = new Map(cluster.clusterClaims.map(c => [c.name, c.value]));
  const byName = (items: (ClusterClaim | ClusterProperty)[]) =>
    new Map(items.map(c => [c.metadata.name, c]));
  const local = byName(claims);
  const about = byName(properties);
  let custom = 0;
  return [...new Set([...local.keys(), ...about.keys(), ...reported.keys()])].sort().map(name => {
    const claim = local.get(name);
    const property = about.get(name);
    const entries = [property, claim].filter(Boolean);
    const visible = entries.filter(entry => entry.metadata.labels?.[spokeOnlyLabel] === undefined);
    const kindOf = (entry: ClusterClaim | ClusterProperty) =>
      entry === property ? 'ClusterProperty' : 'ClusterClaim';
    const source = visible.find(entry => claimSourceEnabled(agentSpec, kindOf(entry)) !== false);
    const reserved =
      reservedClaims.has(name) || suffixes.some(suffix => suffix && name.endsWith(suffix));
    const truncated = !!agent && !!source && !reserved && ++custom > limit;
    const ambiguous = !agent && !!property && visible.includes(property);
    const state = !entries.length
      ? 'Hub only'
      : !visible.length
      ? 'Spoke only by label'
      : !source
      ? 'Feature disabled'
      : truncated
      ? 'Custom claim limit exceeded'
      : ambiguous
      ? 'Agent configuration unknown'
      : !reported.has(name)
      ? 'Spoke only'
      : source.claimValue === reported.get(name)
      ? 'In sync'
      : 'Different';
    return {
      name,
      hub: reported.get(name),
      source: !source || ambiguous ? undefined : kindOf(source),
      claim,
      property,
      state,
      expected: !agent || truncated || !source ? undefined : source.claimValue,
    };
  });
}

export function claimSelectorChanges(
  placements: Placement[],
  rows: ReturnType<typeof claimComparison>
) {
  const values = (field: 'hub' | 'expected') =>
    Object.fromEntries(rows.filter(r => r[field] !== undefined).map(r => [r.name, r[field]]));
  const current = values('hub');
  const next = values('expected');
  return placements.flatMap(p => {
    if (p.metadata.deletionTimestamp) return [];
    const spec = p.jsonData.spec;
    const selectors = [
      ...list(spec?.predicates).map((predicate, i) => ({
        name: 'predicates[' + i + ']',
        selector: predicate.requiredClusterSelector?.claimSelector,
      })),
      ...list(spec?.decisionStrategy?.groupStrategy?.decisionGroups).map(group => ({
        name: 'decisionGroups · ' + group.groupName,
        selector: group.groupClusterSelector?.claimSelector,
      })),
    ];
    return selectors.flatMap(({ name, selector }) => {
      if (!selector?.matchExpressions?.length) return [];
      const before = matchesSelector(current, selector);
      const after = matchesSelector(next, selector);
      return before === after ? [] : [{ p, name, before, after }];
    });
  });
}
