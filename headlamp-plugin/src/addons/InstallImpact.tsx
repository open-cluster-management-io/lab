import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import { useLayoutEffect } from 'react';
import { namespaceAllowed } from '../common/namespaces';
import {
  isResourceListLoading,
  ResourceErrorNotice,
  ResourceListResult,
} from '../common/ResourceState';
import { list, placementLabel } from '../map/resources';
import { useDecisionReports } from '../placements/reports';
import { ManagedClusterAddOn, PlacementDecision } from '../resources';
import { isConfigName, validInstallStrategy } from './configuration';
import { DependentAddOns } from './Lifecycle';
type Spec = Record<string, any>;
function placements(spec: Spec) {
  return spec.installStrategy?.type === 'Placements' ? list(spec.installStrategy.placements) : [];
}
function path(ref: Spec) {
  return [ref.namespace, ref.name].filter(Boolean).join('/');
}

export function effectiveConfig(defaults: unknown, placement: unknown, local: unknown) {
  const result = new Map<string, string[]>();
  // A more specific layer replaces all references for that group/resource.
  for (const configs of [defaults, placement, local]) {
    const seen = new Set<string>();
    for (const c of list(configs)) {
      if (!isConfigName(c.name)) continue;
      const key = [c.resource, c.group].filter(Boolean).join('.');
      if (!seen.has(key)) result.set(key, []);
      seen.add(key);
      result.get(key).push(path(c));
    }
  }
  return [...result].map(([key, names]) => key + ' · ' + names.join(', ')).join(' / ');
}

export function installImpact(
  spec: Spec,
  installed: ManagedClusterAddOn[],
  decisions: PlacementDecision[],
  allowedNamespaces: string[] = [],
  empty = new Set<string>()
) {
  const paths = new Map<string, string[]>();
  const targets = new Map<string, Spec>();
  const missing: string[] = [];
  for (const placement of placements(spec)) {
    const matches = decisions.filter(
      d =>
        d.metadata.namespace === placement.namespace &&
        d.metadata.labels?.[placementLabel] === placement.name
    );
    if (!matches.length && empty.has(path(placement))) continue;
    if (!matches.length || matches.some(d => !d.decisions || d.metadata.deletionTimestamp)) {
      missing.push(path(placement));
      continue;
    }
    for (const decision of matches)
      for (const c of decision.decisions) {
        targets.set(c.clusterName, placement);
        paths.set(c.clusterName, [
          ...(paths.get(c.clusterName) ?? []),
          path(placement) + ' · ' + (list(placement.configs).map(path).join(', ') || '-'),
        ]);
      }
  }
  const actual = new Map(installed.map(a => [a.metadata.namespace, a]));
  const automatic = spec.installStrategy?.type === 'Placements';
  const rows = Array.from(new Set([...actual.keys(), ...targets.keys()]))
    .sort()
    .map(cluster => {
      const item = actual.get(cluster);
      const placement = targets.get(cluster);
      const removing = automatic && !placement;
      const hidden = !namespaceAllowed(allowedNamespaces, cluster);
      const action =
        (missing.length && !placement) || hidden
          ? 'Unknown'
          : removing
          ? 'Remove'
          : !item
          ? 'Install'
          : automatic
          ? 'Keep'
          : 'Manual';
      return {
        cluster,
        action,
        sources: [
          list(spec.defaultConfigs)
            .filter(c => isConfigName(c.name))
            .map(path)
            .join(', '),
          ...(paths.get(cluster) ?? []),
          ...list(item?.jsonData.spec?.configs).map(path),
        ].filter(Boolean),
        placement: placement ? path(placement) : '',
        hidden,
        config:
          hidden || removing || missing.length
            ? ''
            : effectiveConfig(
                spec.defaultConfigs,
                placement?.configs,
                item?.jsonData.spec?.configs
              ),
        overrides: list(item?.jsonData.spec?.configs).map(path).join(', '),
      };
    });
  return { rows, missing };
}

function ConfirmRemoval({
  names,
  report,
}: {
  names: string | null;
  report: (names: string | null) => void;
}) {
  useLayoutEffect(() => {
    report(names);
    return () => report(null);
  }, [names, report]);
  return null;
}
export function InstallImpact({
  reportRemoval,
  hub,
  name,
  before,
  after,
  installations,
}: {
  hub: string;
  name?: string;
  reportRemoval?: (names: string | null) => void;
  before: Spec;
  after: Spec;
  installations: ResourceListResult<ManagedClusterAddOn>;
}) {
  const { t } = useTranslation();
  const refs = [...placements(before), ...placements(after)];
  const namespaces = [
    ...new Set(refs.map(r => r.namespace).filter(n => typeof n === 'string' && n)),
  ];
  const decisions = useDecisionReports(hub, namespaces);
  if (installations.error)
    return <ResourceErrorNotice resource="ManagedClusterAddOn" error={installations.error} />;
  if (namespaces.length && decisions.error)
    return <ResourceErrorNotice resource={decisions.resource} error={decisions.error} />;
  if (
    isResourceListLoading(installations) ||
    (namespaces.length && isResourceListLoading(decisions))
  )
    return <p>{t('Loading…')}</p>;
  if (!validInstallStrategy(after))
    return <Alert severity="warning">{t('Invalid install strategy')}</Alert>;
  const allowed = K8s.cluster.getAllowedNamespaces(hub);
  const empty = new Set(decisions.empty.map(p => path(p.metadata)));
  const current = installImpact(before, installations.items, decisions.items ?? [], allowed, empty);
  const proposed = installImpact(after, installations.items, decisions.items ?? [], allowed, empty);
  const previous = new Map(current.rows.map(r => [r.cluster, r]));
  const missing = [...new Set([...current.missing, ...proposed.missing])];
  const removed = proposed.rows.filter(r => r.action === 'Remove').map(r => r.cluster);
  return (
    <>
      {reportRemoval && (
        <ConfirmRemoval
          report={reportRemoval}
          names={
            proposed.missing.length && installations.items.length
              ? null
              : removed.length && removed.length === installations.items.length
              ? removed.sort().join(', ')
              : ''
          }
        />
      )}
      <p>
        {t('Current installations')} ·{' '}
        {installations.items.map(i => i.metadata.namespace).join(', ') || '-'}
      </p>
      {!!allowed.length && (
        <Alert severity="info">
          {t('Only installations in permitted namespaces are visible.')}
        </Alert>
      )}
      {!!missing.length && (
        <Alert severity="warning">
          {t('No visible decisions')} · {missing.join(', ')}
        </Alert>
      )}
      {after.installStrategy?.type === 'Placements' ? (
        <p>{t('The last matching placement wins. Cluster overrides take precedence.')}</p>
      ) : (
        <p>{t('Manual mode leaves existing installations in place.')}</p>
      )}
      {name && !!removed.length && <DependentAddOns hub={hub} name={name} clusters={removed} />}
      <SimpleTable
        data={proposed.rows}
        emptyMessage={
          proposed.missing.length
            ? t('Waiting for placement decisions')
            : t('No clusters selected.')
        }
        columns={[
          { label: t('Cluster'), datum: 'cluster' },
          { label: t('Action'), getter: r => t(r.action) },
          {
            label: 'Placement',
            getter: r => (proposed.missing.length ? t('Unknown') : r.placement || '-'),
          },
          {
            label: t('Current configuration'),
            getter: r =>
              current.missing.length || r.hidden
                ? t('Unknown')
                : previous.get(r.cluster)?.config || '-',
          },
          {
            label: t('Proposed configuration'),
            getter: r => (proposed.missing.length || r.hidden ? t('Unknown') : r.config || '-'),
          },
          {
            label: t('Defaults → matching placements → overrides'),
            getter: r => (r.hidden ? t('Unknown') : r.sources.join(' → ') || '-'),
          },
          { label: t('Cluster overrides'), datum: 'overrides' },
        ]}
      />
    </>
  );
}
