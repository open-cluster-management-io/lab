import { list } from '../map/resources';

function pointer(key: string) {
  return '/' + key.replace(/~/g, '~0').replace(/\//g, '~1');
}

function fieldPointer(expression: string, desired?: ObjectData) {
  let rest =
    expression.startsWith('{') && expression.endsWith('}') ? expression.slice(1, -1) : expression;
  let obj = desired;
  let result = '';
  while (rest) {
    const part =
      /^(?:\.((?:[\w/-]|\\[./])+)|\[(\d+)\]|\[['"]([^'"]+)['"]\]|\[\?\(@\.name\s*==\s*['"]([^'"]+)['"]\)\])/.exec(
        rest
      );
    if (!part) return;
    let key = part[1]?.replace(/\\([./])/g, '$1') ?? part[2] ?? part[3];
    if (part[4]) {
      if (!Array.isArray(obj) || obj.filter(v => v?.name === part[4]).length !== 1) return;
      key = String(obj.findIndex(v => v?.name === part[4]));
    }
    result += pointer(key);
    obj = obj?.[key];
    rest = rest.slice(part[0].length);
  }
  return result || undefined;
}

// Only paths with an unambiguous mapping to a field can be evaluated in the browser.
export function ignoredPaths(
  strategy?: Record<string, any>,
  condition: 'OnSpokeChange' | 'OnSpokePresent' = 'OnSpokePresent',
  desired?: ObjectData,
  unsupported?: string[]
) {
  const paths = new Set<string>();
  if (strategy?.type !== 'ServerSideApply') return paths;
  for (const rule of list(strategy.serverSideApply?.ignoreFields)) {
    if ((rule.condition ?? 'OnSpokePresent') !== condition) continue;
    if (rule.jqPathExpressions?.length) {
      unsupported?.push(...list<string>(rule.jqPathExpressions));
      return;
    }
    for (const path of rule.jsonPointers ?? []) {
      if (typeof path !== 'string' || !path.startsWith('/') || /~(?![01])/.test(path)) return;
      paths.add(path);
    }
    for (const path of rule.jsonPaths ?? []) {
      if (typeof path !== 'string') return;
      const field = fieldPointer(path, desired);
      if (field) paths.add(field);
      else {
        const prefix = /^\{?(?:\.[\w-]+)+/.exec(path)?.[0]?.replace(/^\{/, '');
        if (!prefix || !unsupported) return;
        unsupported.push(path);
        paths.add(fieldPointer(prefix));
      }
    }
  }
  return paths;
}

// Compare the decimal and binary units used in Pod CPU and memory quantities exactly.
export function quantity(value: unknown) {
  if (typeof value !== 'number' && typeof value !== 'string') return;
  const m = /^([+-]?)(\d+)(?:\.(\d*))?(n|u|m|k|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei|[eE][+-]?\d+)?$/.exec(
    String(value).replace(/^([+-]?)\./, '$10.')
  );
  if (!m) return;
  const units = ['n', 'u', 'm', '', 'k', 'M', 'G', 'T', 'P', 'E'];
  const suffix = m[4] ?? '';
  const binary = suffix.endsWith('i');
  const scale =
    (binary ? 0 : suffix.length > 1 ? Number(suffix.slice(1)) : 3 * (units.indexOf(suffix) - 3)) -
    (m[3]?.length ?? 0);
  const number =
    BigInt(m[1] + m[2] + (m[3] ?? '')) *
    (binary ? BigInt(1024) ** BigInt('KMGTPE'.indexOf(suffix[0]) + 1) : BigInt(1));
  return number === BigInt(0)
    ? '0'
    : number.toString().replace(/0+$/, '') +
        'e' +
        (scale + (number.toString().match(/0+$/)?.[0].length ?? 0));
}
type ObjectData = Record<string, any>;
// Examine only declared fields. Match named entries even if a webhook inserted a sidecar.
export function driftPaths(desired: ObjectData, live: ObjectData, ignored = new Set<string>()) {
  const changes: string[] = [];
  const builtIn = !desired.apiVersion || ['v1', 'apps/v1', 'batch/v1'].includes(desired.apiVersion);
  const claim = desired.apiVersion === 'v1' && desired.kind === 'PersistentVolumeClaim';
  function compare(want: any, actual: any, path: string) {
    if (ignored.has(path) || want === actual) return;
    if (
      builtIn &&
      (/\/(?:initContainers|containers)\/\d+\/resources\/(?:requests|limits)\/[^/]+$/.test(path) ||
        (claim && /^\/spec\/resources\/(?:requests|limits)\/storage$/.test(path)))
    ) {
      const expected = quantity(want);
      if (expected !== undefined && expected === quantity(actual)) return;
    }
    if (Array.isArray(want) && Array.isArray(actual)) {
      const named =
        /\/(containers|initContainers|env|volumes|imagePullSecrets)$/.test(path) &&
        builtIn &&
        want.length > 0 &&
        want.every(v => typeof v?.name === 'string');
      const names = new Set(named ? want.map(v => v.name) : []);
      if (named && names.size !== want.length) {
        changes.push(path);
        return;
      }
      const byName = named ? new Map(actual.map(v => [v?.name, v])) : undefined;
      if (named && byName.size !== actual.length) {
        changes.push(path);
        return;
      }
      // Init containers run in order, and env entries can expand earlier variables.
      // Ignore injected entries but preserve the relative order of declared names.
      if (named && /\/(initContainers|env)$/.test(path)) {
        const live = actual.filter(v => names.has(v?.name));
        const declared = want.filter(v => byName.has(v.name));
        if (live.length !== declared.length || live.some((v, i) => v.name !== declared[i].name))
          changes.push(path);
      }
      if (!named && want.length !== actual.length) {
        changes.push(path);
        return;
      }
      want.forEach((v, i) => compare(v, named ? byName.get(v.name) : actual[i], path + '/' + i));
      return;
    }
    if (
      want &&
      typeof want === 'object' &&
      !Array.isArray(want) &&
      (actual === undefined || (actual && typeof actual === 'object' && !Array.isArray(actual)))
    ) {
      if (actual === undefined && !Object.keys(want).length) changes.push(path);
      for (const key of Object.keys(want)) {
        if (path === '' && ['kind', 'apiVersion', 'status'].includes(key)) continue;
        if (path === '/metadata' && !['labels', 'annotations'].includes(key)) continue;
        if (
          path === '/metadata/annotations' &&
          key === 'kubectl.kubernetes.io/last-applied-configuration'
        )
          continue;
        compare(want[key], actual?.[key], path + pointer(key));
      }
      return;
    }
    if (want === null && actual === undefined) return;
    changes.push(path);
  }
  compare(desired, live, '');
  return changes;
}
