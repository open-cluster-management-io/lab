import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { apiGroup, list, servesGroup } from '../map/resources';
import type { Manifest } from '../resources';

type Target = { group?: string; name?: string; namespace?: string; resource?: string };

// The work agent treats only '*' as special in manifestConfigs names and namespaces.
function matchesPattern(value = '', pattern = '') {
  if (typeof pattern !== 'string' || typeof value !== 'string') return false;
  if (!pattern.includes('*')) return value === pattern;
  const parts = pattern.split('*');
  const prefix = parts.shift()!;
  const suffix = parts.pop()!;
  if (!value.startsWith(prefix) || !value.endsWith(suffix)) return false;
  let start = prefix.length;
  for (const part of parts) {
    const index = value.indexOf(part, start);
    if (index < 0) return false;
    start = index + part.length;
  }
  return start <= value.length - suffix.length;
}

export function configTargets(id: Target, target: Target) {
  return (
    !!id?.name &&
    (!target.resource || id.resource === target.resource) &&
    (id.group || '') === (target.group || '') &&
    matchesPattern(target.name, id.name) &&
    matchesPattern(target.namespace, id.namespace)
  );
}

// FindManifestConfiguration uses the first matching non-nil strategy, independently of feedback.
export function manifestStrategy(spec: Record<string, any>, target: Target) {
  if (!target.resource) return;
  return list(spec?.manifestConfigs).find(
    c => c.updateStrategy && configTargets(c.resourceIdentifier, target)
  )?.updateStrategy;
}

export function manifestAddress(status: Record<string, any> | undefined, m: Manifest) {
  const group = apiGroup(m.apiVersion);
  const matches = (r: Record<string, string>) =>
    (r.group || '') === group &&
    (r.namespace || '') === (m.metadata?.namespace || '') &&
    r.name === m.metadata?.name;
  // A Kind is not a plural resource name. Prefer the agent's mapping for CRDs.
  const reported = list(status?.resourceStatus?.manifests)
    .map(r => r.resourceMeta)
    .find(r => r && r.kind === m.kind && matches(r));
  const plural =
    reported?.resource ||
    Object.values(K8s.ResourceClasses ?? {}).find(c => c.kind === m.kind && servesGroup(c, group))
      ?.apiName;

  const target = {
    group,
    resource: plural,
    name: m.metadata?.name,
    namespace: m.metadata?.namespace,
  };
  return { group, plural, matches, target };
}

export function readOnlyManifest(
  m: Manifest,
  spec?: Record<string, any>,
  status?: Record<string, any>
) {
  const { target } = manifestAddress(status, m);
  if (
    !target.resource &&
    list(spec?.manifestConfigs).some(
      c => c.updateStrategy?.type === 'ReadOnly' && configTargets(c.resourceIdentifier, target)
    )
  )
    return undefined;
  return manifestStrategy(spec, target)?.type === 'ReadOnly';
}
