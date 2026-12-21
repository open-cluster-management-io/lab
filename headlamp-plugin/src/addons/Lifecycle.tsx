import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import AddOnLink from '../common/AddOnLink';
import { Expandable } from '../common/Expandable';
import { isResourceListLoading, ResourceErrorNotice, scopedList } from '../common/ResourceState';
import { list } from '../map/resources';
import { ClusterManagementAddOn, ManagedClusterAddOn } from '../resources';
import { installationHealth } from './configuration';
import { AddOnHealth } from './Health';
import { Hosting } from './Hosting';

export function Lifecycle({
  item,
  definition,
}: {
  item: ManagedClusterAddOn;
  definition?: ClusterManagementAddOn;
}) {
  const { t } = useTranslation();
  const { status } = item.jsonData;
  const { finalizers, deletionTimestamp } = item.metadata;
  const stages = [
    'HostingClusterValidity',
    'RegistrationApplied',
    'ManifestApplied',
    'HostingManifestApplied',
    'Configured',
    'Progressing',
    'Available',
    'Degraded',
    'HookManifestCompleted',
  ];
  const conditions = stages
    .map(type => list(status?.conditions).find(c => c.type === type))
    .filter(Boolean);
  const state = installationHealth(status);
  return (
    <Expandable
      title={
        deletionTimestamp
          ? [t('Deleting'), state.reason?.type === 'HookManifestCompleted' && t(state.state)]
              .filter(Boolean)
              .join(' · ')
          : t(state.state)
      }
    >
      <Hosting item={item} definition={definition} />
      <AddOnHealth item={item} />
      {conditions.map(c => (
        <p key={c.type}>
          {[c.type, c.status, c.reason, c.message, c.lastTransitionTime]
            .filter(Boolean)
            .join(' · ')}
        </p>
      ))}
      {deletionTimestamp && (
        <p>
          {t('Deletion requested')} · {deletionTimestamp}
        </p>
      )}
      {!!finalizers?.length && (
        <p>
          {t('Finalizers')} · {finalizers.join(', ')}
        </p>
      )}
    </Expandable>
  );
}

export function dependencyImpact(
  name: string,
  definitions: ClusterManagementAddOn[],
  installations: ManagedClusterAddOn[]
) {
  const installed = new Map<string, Set<string>>();
  for (const a of installations) {
    const ns = a.metadata.namespace;
    if (!installed.has(ns)) installed.set(ns, new Set());
    installed.get(ns).add(a.metadata.name);
  }
  const dependents = new Map<string, { name: string; optional: boolean }[]>();
  for (const d of definitions)
    for (const ref of list(d.jsonData.spec?.dependencies)) {
      if (!dependents.has(ref.name)) dependents.set(ref.name, []);
      dependents.get(ref.name).push({ name: d.metadata.name, optional: ref.type === 'Optional' });
    }
  const rows: { cluster: string; addon: string; dependency: string; optional: boolean }[] = [];
  for (const [cluster, members] of installed) {
    const queue = [name];
    const seen = new Set(queue);
    for (const parent of queue)
      for (const child of dependents.get(parent) ?? []) {
        if (child.name === name || !members.has(child.name)) continue;
        rows.push({ cluster, addon: child.name, dependency: parent, optional: child.optional });
        // Optional dependencies can degrade an add-on without making it unavailable.
        if (!child.optional && !seen.has(child.name)) {
          queue.push(child.name);
          seen.add(child.name);
        }
      }
  }
  return rows;
}

export function DependentAddOns({
  hub,
  name,
  clusters,
}: {
  hub: string;
  name: string;
  clusters: string[];
}) {
  const { t } = useTranslation();
  const definitions = scopedList(ClusterManagementAddOn.useList({ clusters: [hub] }));
  const installed = scopedList(
    ManagedClusterAddOn.useList({ clusters: [hub], namespace: clusters }),
    hub
  );
  if (definitions.error)
    return <ResourceErrorNotice resource="ClusterManagementAddOn" error={definitions.error} />;
  if (installed.error)
    return <ResourceErrorNotice resource="ManagedClusterAddOn" error={installed.error} />;
  if (isResourceListLoading(definitions) || isResourceListLoading(installed))
    return <p>{t('Loading…')}</p>;
  const cycle = dependencyCycle(name, definitions.items);
  const removed = new Set(clusters);
  const rows = dependencyImpact(
    name,
    definitions.items,
    installed.items.filter(i => removed.has(i.metadata.namespace))
  );
  if (!rows.length && !cycle)
    return <p>{t('No dependent installations found in visible namespaces.')}</p>;
  return (
    <Alert severity="warning">
      {cycle && (
        <p>
          {t('Dependency cycle')} · {cycle.join(' → ')}
        </p>
      )}
      <strong>{t('Affected add-ons')}</strong>
      <SimpleTable
        data={rows}
        columns={[
          { label: t('Cluster'), datum: 'cluster' },
          { label: t('Add-on'), getter: r => <AddOnLink hub={hub} name={r.addon} /> },
          { label: t('Dependency'), datum: 'dependency' },
          {
            label: t('Impact if missing'),
            getter: r => (r.optional ? t('Degraded') : t('Unavailable')),
          },
        ]}
      />
    </Alert>
  );
}

export function dependencyCycle(name: string, defs: ClusterManagementAddOn[]) {
  const edges = new Map(defs.map(d => [d.metadata.name, list(d.jsonData.spec?.dependencies)]));
  const checked = new Set<string>();
  function visit(n: string, path: string[]): string[] | undefined {
    if (path.includes(n)) return [...path.slice(path.indexOf(n)), n];
    if (checked.has(n)) return;
    checked.add(n);
    for (const dep of edges.get(n) ?? []) {
      const cycle = visit(dep.name, [...path, n]);
      if (cycle) return cycle;
    }
  }
  return visit(name, []);
}
