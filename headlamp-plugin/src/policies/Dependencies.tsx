import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SectionBox, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import {
  isResourceListLoading,
  readableItems,
  ResourceErrorNotice,
  scopedList,
} from '../common/ResourceState';
import { list, policyClusterLabel, rootPolicyLabel } from '../map/resources';
import { Policy, PolicySet } from '../resources';

function requirements(policy: Policy) {
  const spec = policy.jsonData.spec;
  const global = list(spec?.dependencies);
  const templates = list(spec?.['policy-templates']);
  return (templates.length ? templates : [{}]).flatMap(template =>
    [...global, ...list(template.extraDependencies)].map(dep => ({
      template: template.objectDefinition?.metadata?.name ?? '-',
      ignorePending: template.ignorePending === true,
      dep,
    }))
  );
}

export function dependencyRows(policy: Policy, policies: Policy[], sets: PolicySet[]) {
  return dependencyResolver(policy.cluster, policies, sets)(policy);
}

export function dependencyResolver(hub: string, policies: Policy[], sets: PolicySet[]) {
  const roots = new Map<string, Policy>();
  const copies = new Map<string, Policy>();
  // Template names are only unique within a namespace and resource kind.
  const reports = new Map<string, { item: Policy; observed: string } | null>();
  for (const p of policies) {
    if (p.cluster !== hub || p.metadata.deletionTimestamp) continue;
    const root = p.metadata.labels?.[rootPolicyLabel];
    if (!root) {
      roots.set(p.metadata.namespace + '.' + p.metadata.name, p);
      continue;
    }
    copies.set(p.metadata.namespace + '/' + root, p);
    const details = list(p.jsonData.status?.details);
    for (const template of list(p.jsonData.spec?.['policy-templates'])) {
      const obj = template.objectDefinition;
      const name = obj?.metadata?.name;
      if (!name || !obj.apiVersion || !obj.kind) continue;
      const matches = details.filter(d => d.templateMeta?.name === name);
      const sameName = list(p.jsonData.spec?.['policy-templates']).filter(
        t => t.objectDefinition?.metadata?.name === name
      );
      const report = matches.length === 1 && sameName.length === 1 ? matches[0] : undefined;
      const key = [p.metadata.namespace, obj.apiVersion, obj.kind, name].join('/');
      reports.set(key, reports.has(key) ? null : { item: p, observed: report?.compliant });
    }
  }
  return (policy: Policy) => {
    const { namespace, labels } = policy.metadata;
    const replica = labels?.[rootPolicyLabel];
    const targets = replica
      ? [{ clustername: labels?.[policyClusterLabel] || namespace, clusternamespace: namespace }]
      : list(policy.jsonData.status?.status);
    return requirements(policy).flatMap(({ dep, template, ignorePending }) => {
      const ns = dep.namespace || namespace;
      const isSet = dep.apiVersion === PolicySet.apiVersion && dep.kind === 'PolicySet';
      const group =
        isSet &&
        sets.find(
          s =>
            s.cluster === policy.cluster &&
            s.metadata.namespace === ns &&
            s.metadata.name === dep.name
        );
      const isPolicy = dep.apiVersion === Policy.apiVersion && dep.kind === 'Policy';
      const names = group
        ? list<string>(group.jsonData.spec?.policies).map(n => ns + '.' + n)
        : [
            isPolicy && (dep.namespace || !dep.name?.includes('.'))
              ? ns + '.' + dep.name
              : dep.name,
          ];
      return names.flatMap(name =>
        (targets.length ? targets : [{}]).map(target => {
          const cluster = target.clustername;
          const clusterNS = target.clusternamespace || cluster;
          const root = isPolicy || group ? roots.get(name) : undefined;
          const copy =
            (isPolicy || group) && clusterNS ? copies.get(clusterNS + '/' + name) : undefined;
          const report = reports.get([clusterNS, dep.apiVersion, dep.kind, name].join('/'));
          const observed = report
            ? report.observed
            : copy
            ? copy.jsonData.status?.compliant
            : cluster &&
              !root?.jsonData.spec?.disabled &&
              list(root?.jsonData.status?.status).find(c => c.clustername === cluster)?.compliant;
          const required = dep.compliance;
          const state =
            !observed || !required
              ? 'Unknown'
              : observed === required
              ? 'Satisfied'
              : ignorePending
              ? 'Waiting (ignorePending)'
              : 'Blocked';
          const item = report?.item ?? copy ?? root;
          return {
            cluster,
            template,
            ignorePending,
            item,
            required,
            observed,
            state,
            dependency: group
              ? 'PolicySet ' + ns + '/' + dep.name + ' → ' + name
              : dep.kind +
                ' ' +
                (isPolicy ? name : [dep.namespace, name].filter(Boolean).join('/')),
          };
        })
      );
    });
  };
}

export function PolicyDependencies({ policy }: { policy: Policy }) {
  const deps = requirements(policy);
  if (!deps.length) return null;
  return (
    <DependencyReports
      policy={policy}
      includeSets={deps.some(r => ['Policy', 'PolicySet'].includes(r.dep.kind))}
    />
  );
}

function DependencyReports({ policy, includeSets }: { policy: Policy; includeSets: boolean }) {
  const { t } = useTranslation();
  const hub = policy.cluster;
  const policies = scopedList(Policy.useList({ clusters: [hub] }), hub);
  const sets = scopedList(PolicySet.useList({ clusters: includeSets ? [hub] : [] }), hub);
  const loading = isResourceListLoading(policies) || (includeSets && isResourceListLoading(sets));
  const resolve = dependencyResolver(hub, readableItems(policies), readableItems(sets));
  function trace(root: Policy, cluster: string, path: string[]): string[] {
    const key = root.metadata.namespace + '/' + root.metadata.name;
    if (path.includes(key)) return [[...path, key].join(' → ') + ' · ' + t('Dependency cycle')];
    const unresolved = resolve(root).filter(
      r => r.cluster === cluster && r.state === 'Blocked' && !r.ignorePending
    );
    if (!unresolved.length) return [[...path, key].join(' → ')];
    return unresolved.flatMap(r =>
      r.item ? trace(r.item, cluster, [...path, key]) : [[...path, key, r.dependency].join(' → ')]
    );
  }
  const rows = dependencyRows(
    policy,
    policies.error ? [] : readableItems(policies),
    includeSets && !sets.error ? readableItems(sets) : []
  );
  return (
    <SectionBox title={t('Policy dependencies')}>
      <p>
        {t(
          'A waiting template with ignorePending reports Compliant. Unknown means the dependency result is not visible on this hub.'
        )}
      </p>
      {policies.error && <ResourceErrorNotice error={policies.error} resource="Policy" />}
      {includeSets && sets.error && <ResourceErrorNotice error={sets.error} resource="PolicySet" />}
      {loading && <p>{t('Loading…')}</p>}
      <SimpleTable
        data={rows}
        emptyMessage={t('No matching dependencies.')}
        columns={[
          { label: t('Cluster'), getter: r => r.cluster || '-' },
          { label: t('Template'), datum: 'template' },
          {
            label: t('Dependency'),
            getter: r => (r.item ? <Link kubeObject={r.item}>{r.dependency}</Link> : r.dependency),
          },
          { label: t('Required compliance'), getter: r => t(r.required || 'Unknown') },
          { label: t('Reported compliance'), getter: r => t(r.observed || 'Unknown') },
          {
            label: t('Blocking path'),
            getter: r =>
              r.state === 'Blocked' && r.item
                ? [...new Set(trace(r.item, r.cluster, []))].join(' / ')
                : '-',
          },
          { label: 'ignorePending', getter: r => String(r.ignorePending) },
          { label: t('Status'), getter: r => t(r.state) },
        ]}
      />
    </SectionBox>
  );
}
