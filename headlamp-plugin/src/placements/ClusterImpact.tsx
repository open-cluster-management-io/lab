import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import { effectiveConfig } from '../addons/InstallImpact';
import { namespaceAllowed } from '../common/namespaces';
import PlacementLink from '../common/PlacementLink';
import {
  isResourceListLoading,
  readableItems,
  ResourceErrorNotice,
  ResourceListResult,
  scopedList,
  SourceStates,
} from '../common/ResourceState';
import { gateEnabled, useHubManager } from '../common/useHubManager';
import { useNow } from '../common/useNow';
import { bindingFields } from '../common/writes';
import { replicaSetOf, workPlacementLabel } from '../manifestworkreplicaset/owner';
import { delegatedScheduling, list, ResourceObject, rootPolicyLabel } from '../map/resources';
import { GitOpsImpact } from '../overview/GitOps';
import { distribution, enforcementChanges } from '../policies/distribution';
import {
  ClusterManagementAddOn,
  ManagedCluster,
  ManagedClusterAddOn,
  ManagedClusterSet,
  ManagedClusterSetBinding,
  ManifestWork,
  ManifestWorkReplicaSet,
  Placement,
  PlacementBinding,
  PlacementDecision,
  Policy,
  PolicySet,
} from '../resources';
import { decisionCoverage, emptySelections, useDecisionReports } from './reports';
import { eligibility, placementProblem, selectionChecks, targetsByPlacement } from './selection';

type Change =
  | { member: string; labels: Record<string, string>; taints?: unknown[] }
  | { set: string; spec?: Record<string, unknown> }
  | { binding: string; namespace: string; bind: boolean };

function selectedByPlacement(namespace: string, reports: PlacementDecision[], empty: Placement[]) {
  return targetsByPlacement(
    reports.filter(d => d.metadata.namespace === namespace),
    empty.filter(p => p.metadata.namespace === namespace)
  );
}

/** A source that cannot yet be trusted: it failed, or it is still being read. */
function unsettled(result: ResourceListResult<unknown>) {
  return !!(result.error || result.isFetching || isResourceListLoading(result));
}

export function selectionImpact(
  change: Change,
  placements: Placement[],
  decisions: PlacementDecision[],
  members: ResourceObject[],
  sets: ResourceObject[],
  bindings: ManagedClusterSetBinding[],
  now: number
) {
  const nextSets = 'set' in change ? sets.filter(s => s.metadata.name !== change.set) : sets;
  if ('set' in change && change.spec)
    nextSets.push({ metadata: { name: change.set, uid: '' }, spec: change.spec });
  const candidates =
    'member' in change ? members.filter(m => m.metadata.name === change.member) : members;
  const reports = decisionCoverage(placements, decisions);
  const empty = emptySelections(placements, reports.pending);
  const namespaces = new Set(placements.map(p => p.metadata.namespace));
  return [...namespaces].flatMap(namespace => {
    const affectedNamespace = !('binding' in change) || change.namespace === namespace;
    const bound = new Set(
      bindings
        .filter(b => b.metadata.namespace === namespace && !b.metadata.deletionTimestamp)
        .map(b => b.metadata.name)
    );
    const nextBound = new Set(bound);
    if (affectedNamespace && 'binding' in change) {
      if (change.bind) nextBound.add(change.binding);
      else nextBound.delete(change.binding);
    }
    const selected = selectedByPlacement(namespace, reports.items, empty);
    return placements
      .filter(p => p.metadata.namespace === namespace && !p.metadata.deletionTimestamp)
      .map(p => {
        const name = p.metadata.name;
        const current = selected.get(name);
        const spec = p.jsonData.spec ?? {};
        const unknown = !current || delegatedScheduling(p.metadata) || !!placementProblem(spec);
        const leaving: string[] = [];
        const eligible: string[] = [];
        const entering: string[] = [];
        const uncertain: string[] = [];
        if (affectedNamespace && !unknown && spec.numberOfClusters !== 0)
          for (const member of candidates) {
            const cluster = member.metadata.name;
            const chosen = current.has(cluster);
            const next =
              'member' in change
                ? {
                    ...member,
                    metadata: { ...member.metadata, labels: change.labels },
                    spec: { ...member.spec, taints: change.taints ?? member.spec?.taints },
                  }
                : member;
            const before = eligibility(selectionChecks(spec, member, sets, bound, chosen, now));
            const after = eligibility(
              selectionChecks(spec, next, nextSets, nextBound, chosen, now)
            );
            if (before === after && !(after === 'Unknown' && 'member' in change)) continue;
            if (chosen && after === 'Excluded') leaving.push(cluster);
            else if (after === 'Candidate' && !chosen) {
              eligible.push(cluster);
              if (spec.numberOfClusters === undefined || spec.numberOfClusters === null)
                entering.push(cluster);
              else uncertain.push(cluster);
            } else if (after === 'Unknown') uncertain.push(cluster);
          }
        if (
          uncertain.length &&
          current &&
          spec.numberOfClusters > 0 &&
          current.size - leaving.length + uncertain.filter(c => !current.has(c)).length >
            spec.numberOfClusters
        ) {
          for (const c of current)
            if (!leaving.includes(c) && !uncertain.includes(c)) uncertain.push(c);
        }
        // A vacated slot can go to a previously unselected member whose labels did not change.
        if (leaving.length && spec.numberOfClusters > 0)
          for (const member of members) {
            const cluster = member.metadata.name;
            if (current.has(cluster) || uncertain.includes(cluster)) continue;
            if (
              eligibility(selectionChecks(spec, member, nextSets, nextBound, false, now)) !==
              'Excluded'
            )
              uncertain.push(cluster);
          }
        return { namespace, name, unknown, leaving, entering, eligible, uncertain, selected };
      });
  });
}

export function ClusterImpact({ hub, change }: { hub: string; change: Change }) {
  const { t } = useTranslation();
  const scope = { clusters: [hub] };
  const members = scopedList(ManagedCluster.useList(scope));
  const sets = scopedList(ManagedClusterSet.useList(scope));
  const bindings = scopedList(ManagedClusterSetBinding.useList(scope), hub);
  const placements = scopedList(Placement.useList(scope), hub);
  const decisions = scopedList(PlacementDecision.useList(scope), hub);
  const now = useNow(
    placements.items?.some(p =>
      list(p.jsonData.spec?.tolerations).some(rule => rule.tolerationSeconds !== undefined)
    ) ?? false
  );
  const required = {
    ManagedCluster: members,
    ManagedClusterSet: sets,
    ManagedClusterSetBinding: bindings,
    Placement: placements,
    PlacementDecision: decisions,
  };
  const blocked = Object.entries(required).find(([, r]) => unsettled(r));
  if (blocked)
    return blocked[1].error ? (
      <ResourceErrorNotice resource={blocked[0]} error={blocked[1].error} />
    ) : (
      <p>{t('Loading…')}</p>
    );
  const changes = selectionImpact(
    change,
    placements.items,
    decisions.items,
    members.items.map(m => m.jsonData),
    sets.items.map(s => s.jsonData),
    bindings.items,
    now
  );
  const affected = changes.filter(r => r.leaving.length || r.eligible.length || r.uncertain.length);
  const missing = changes.filter(
    r => r.unknown && (!('binding' in change) || r.namespace === change.namespace)
  );
  return (
    <>
      <h4>{t('Placement impact')}</h4>
      <p>
        {t(
          'Based on current decisions. Ranking, CEL and controller updates may change the final targets.'
        )}
      </p>
      {!!K8s.cluster.getAllowedNamespaces(hub).length && (
        <p>{t('Only permitted namespaces are included.')}</p>
      )}
      {!!missing.length && (
        <Alert severity="warning">
          {t('Selection unknown')} · {missing.map(r => r.namespace + '/' + r.name).join(', ')}
        </Alert>
      )}
      <SimpleTable
        data={affected}
        emptyMessage={t('No known changes to eligibility.')}
        columns={[
          {
            label: 'Placement',
            getter: r => (
              <PlacementLink hub={hub} namespace={r.namespace} name={r.name}>
                {r.namespace}/{r.name}
              </PlacementLink>
            ),
          },
          { label: t('Leaving distribution'), getter: r => r.leaving.join(', ') || '-' },
          { label: t('New candidates'), getter: r => r.eligible.join(', ') || '-' },
          { label: t('Unknown'), getter: r => r.uncertain.join(', ') || '-' },
        ]}
      />
      {affected.length > 0 && (
        <>
          <DistributionImpact hub={hub} changes={changes} />
          <GitOpsImpact
            hub={hub}
            targets={affected.map(r => ({
              namespace: r.namespace,
              name: r.name,
              clusters: [...r.entering, ...r.leaving],
            }))}
          />
        </>
      )}
    </>
  );
}

export function PlacementTargetChanges({
  hub,
  namespace,
  name,
  removed,
  added,
  selected,
  creating,
}: {
  hub: string;
  namespace: string;
  name: string;
  removed: string[];
  added: string[];
  selected: Set<string>;
  creating?: boolean;
}) {
  const { t } = useTranslation();
  const reports = useDecisionReports(hub);
  if (reports.error)
    return <ResourceErrorNotice resource={reports.resource} error={reports.error} />;
  if (isResourceListLoading(reports)) return <p>{t('Loading…')}</p>;
  const namespaces = new Set([namespace, ...reports.items.map(d => d.metadata.namespace)]);
  const changes = [...namespaces].flatMap(ns => {
    const current = selectedByPlacement(ns, reports.items, reports.empty);
    if (creating && ns === namespace && !current.has(name)) current.set(name, new Set());
    return [...current.keys()].map(key => {
      const target = key === name && ns === namespace;
      return {
        namespace: ns,
        name: key,
        selected: current,
        unknown: false,
        uncertain: [],
        eligible: target ? added : [],
        entering: target ? added : [],
        leaving: target ? removed : [],
      };
    });
  });
  const actual = changes
    .find(c => c.name === name && c.namespace === namespace)
    ?.selected.get(name);
  if (!actual || actual.size !== selected.size || [...actual].some(c => !selected.has(c)))
    return <Alert severity="warning">{t('Selection unknown')}</Alert>;
  return <DistributionImpact hub={hub} changes={changes} />;
}

function DistributionImpact({
  hub,
  changes,
}: {
  hub: string;
  changes: ReturnType<typeof selectionImpact>;
}) {
  const { t } = useTranslation();
  const scope = { clusters: [hub] };
  const works = scopedList(ManifestWork.useList(scope), hub);
  const replicaSets = scopedList(ManifestWorkReplicaSet.useList(scope), hub);
  const definitions = scopedList(ClusterManagementAddOn.useList(scope));
  const installations = scopedList(ManagedClusterAddOn.useList(scope), hub);
  const bindings = scopedList(PlacementBinding.useList(scope), hub);
  const sets = scopedList(PolicySet.useList(scope), hub);
  const policies = scopedList(Policy.useList(scope), hub);
  const resources = {
    ManifestWork: works,
    ManifestWorkReplicaSet: replicaSets,
    ClusterManagementAddOn: definitions,
    ManagedClusterAddOn: installations,
    PlacementBinding: bindings,
    PolicySet: sets,
    Policy: policies,
  };
  const rows: { kind: string; name: string; cluster: string; change?: string }[] = [];
  const changed = changes.filter(c => c.leaving.length || c.entering.length || c.uncertain.length);
  const byPath = new Map(changes.map(c => [c.namespace + '/' + c.name, c]));
  let incomplete = Object.values(resources).some(unsettled);
  const enabled =
    gateEnabled(useHubManager(hub), 'workConfiguration', 'ManifestWorkReplicaSet') !== false;
  const deferred: typeof rows = [];
  const replicaChanges = enabled ? rows : deferred;
  for (const replica of readableItems(replicaSets)) {
    if (replica.metadata.deletionTimestamp) continue;
    const { namespace, name } = replica.metadata;
    const sources = replica.placementRefs.map(ref => byPath.get(namespace + '/' + ref.name));
    const additions = new Set(
      sources.flatMap(source => (source ? [...source.entering, ...source.uncertain] : []))
    );
    for (const cluster of additions) {
      if (
        sources.some(
          source =>
            source?.selected.get(source.name)?.has(cluster) &&
            !source.leaving.includes(cluster) &&
            !source.uncertain.includes(cluster)
        )
      )
        continue;
      replicaChanges.push({
        kind: 'ManifestWorkReplicaSet',
        name: namespace + '/' + name,
        cluster,
        change: sources.some(
          source => !source || source.unknown || source.uncertain.includes(cluster)
        )
          ? t('Unknown')
          : t('Add to distribution'),
      });
    }
  }
  for (const work of readableItems(works)) {
    const owner = replicaSetOf(work);
    const placement = work.metadata.labels?.[workPlacementLabel];
    const source = owner && placement && byPath.get(owner.namespace + '/' + placement);
    if (!source) continue;
    const cluster = work.metadata.namespace;
    if (source.leaving.includes(cluster) || source.uncertain.includes(cluster))
      replicaChanges.push({
        kind: 'ManifestWork',
        name: work.metadata.name,
        cluster,
        change: source.uncertain.includes(cluster) ? t('Unknown') : t('May be deleted'),
      });
  }
  const installed = new Map(
    readableItems(installations).map(a => [a.metadata.namespace + '/' + a.metadata.name, a])
  );
  const allowed = K8s.cluster.getAllowedNamespaces(hub);
  for (const addon of readableItems(definitions)) {
    const strategy = addon.jsonData.spec?.installStrategy;
    if (strategy?.type !== 'Placements') continue;
    const refs = list(strategy.placements).map(p => ({
      p,
      row: byPath.get(p.namespace + '/' + p.name),
    }));
    const affected = new Set(
      refs.flatMap(({ row }) => (row ? [...row.entering, ...row.leaving, ...row.uncertain] : []))
    );
    for (const cluster of affected) {
      const target = { kind: 'ClusterManagementAddOn', name: addon.metadata.name, cluster };
      const previous = refs.filter(({ row }) => row?.selected.get(row.name)?.has(cluster)).at(-1);
      const next = refs
        .filter(
          ({ row }) =>
            row &&
            (row.entering.includes(cluster) ||
              (row.selected.get(row.name)?.has(cluster) && !row.leaving.includes(cluster)))
        )
        .at(-1);
      if (refs.some(({ row }) => !row || row.unknown || row.uncertain.includes(cluster))) {
        rows.push({ ...target, change: t('Unknown') });
      } else if (previous === next) continue;
      else if (!next) {
        rows.push(target);
      } else if (!previous) {
        rows.push({ ...target, change: t('Add to distribution') });
      } else if (unsettled(installations) || !namespaceAllowed(allowed, cluster)) {
        rows.push({ ...target, change: t('Configuration unknown') });
      } else {
        const overrides = installed.get(cluster + '/' + addon.metadata.name)?.jsonData.spec
          ?.configs;
        const config = (p: Record<string, any>) =>
          effectiveConfig(addon.jsonData.spec.defaultConfigs, p.configs, overrides);
        const from = config(previous.p);
        const to = config(next.p);
        if (from !== to) rows.push({ ...target, change: (from || '-') + ' → ' + (to || '-') });
      }
    }
  }
  if (![bindings, sets, policies].some(unsettled)) {
    for (const namespace of new Set(changed.map(r => r.namespace))) {
      const same = (item: { metadata: { namespace?: string } }) =>
        item.metadata.namespace === namespace;
      const links = bindings.items
        .filter(same)
        .map(b => ({ name: b.metadata.name, fields: bindingFields(b.jsonData) }));
      const groups = sets.items
        .filter(same)
        .map(s => ({ name: s.metadata.name, spec: s.jsonData.spec }));
      const updates = changed.filter(r => r.namespace === namespace);
      const previous = updates[0].selected;
      const next = new Map(previous);
      for (const r of updates) {
        const projected = new Set(previous.get(r.name));
        r.leaving.forEach(n => projected.delete(n));
        r.entering.forEach(n => projected.add(n));
        next.set(r.name, projected);
      }
      const before = distribution(links, groups, previous);
      const after = distribution(links, groups, next);
      for (const p of policies.items.filter(same)) {
        if (p.metadata.labels?.[rootPolicyLabel] || p.jsonData.spec?.disabled) continue;
        const spec = p.jsonData.spec ?? {};
        const modes = enforcementChanges(p.metadata.name, before, after, spec, spec);
        if (!modes) incomplete = true;
        const target = { kind: 'Policy', name: namespace + '/' + p.metadata.name };
        const paths = new Set(
          before.filter(r => r.policy === p.metadata.name).map(r => r.placement)
        );
        const uncertain = new Set(updates.filter(r => paths.has(r.name)).flatMap(r => r.uncertain));
        for (const cluster of uncertain) rows.push({ ...target, cluster, change: t('Unknown') });
        for (const mode of modes ?? []) {
          if (uncertain.has(mode.cluster)) continue;
          rows.push({
            ...target,
            cluster: mode.cluster,
            change: mode.to === 'Not distributed' ? t('Remove') : t(mode.from) + ' → ' + t(mode.to),
          });
        }
      }
    }
  }
  return (
    <>
      <h4>{t('Distribution and configuration changes')}</h4>
      {!enabled && (
        <Alert severity="info">
          {t('ManifestWorkReplicaSet is disabled on this hub.')}
          {!!deferred.length && (
            <details>
              <summary>{t('Existing Works and possible changes after re-enabling')}</summary>
              {deferred.map((r, i) => (
                <div key={i}>
                  {r.cluster} · {r.kind} · {r.name} · {r.change}
                </div>
              ))}
            </details>
          )}
        </Alert>
      )}
      {incomplete && <Alert severity="warning">{t('Results are incomplete.')}</Alert>}
      <SourceStates results={resources} refetching />
      <SimpleTable
        data={rows}
        emptyMessage={incomplete ? t('Results are incomplete.') : t('No confirmed changes.')}
        columns={[
          { label: t('Cluster'), datum: 'cluster' },
          { label: t('Kind'), datum: 'kind' },
          { label: t('Name'), datum: 'name' },
          { label: t('Change'), getter: r => r.change ?? t('Remove') },
        ]}
      />
    </>
  );
}
