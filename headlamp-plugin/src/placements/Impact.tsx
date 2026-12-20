import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import {
  isResourceListLoading,
  readableItems,
  ResourceListResult,
  scopedList,
  SourceStates,
} from '../common/ResourceState';
import { gateEnabled, useHubManager } from '../common/useHubManager';
import { DeletionImpact } from '../manifestwork/DeletionImpact';
import {
  clusterGroup,
  delegatedScheduling,
  list,
  policyGroup,
  rootPolicyLabel,
} from '../map/resources';
import { GitOpsImpact } from '../overview/GitOps';
import {
  ClusterManagementAddOn,
  ManifestWorkReplicaSet,
  PlacementBinding,
  Policy,
  PolicySet,
} from '../resources';
import { PlacementTargetChanges } from './ClusterImpact';

export function schedulingWarnings(
  metadata: { annotations?: Record<string, string> },
  spec?: Record<string, any>
) {
  const warnings = [];
  if (delegatedScheduling(metadata)) warnings.push('Built-in scheduling disabled');
  if (spec?.spreadPolicy?.spreadConstraints?.length)
    warnings.push('The scheduler ignores spread constraints.');
  return warnings;
}

export function SchedulingWarnings({
  metadata,
  spec,
}: {
  metadata: { annotations?: Record<string, string> };
  spec?: Record<string, any>;
}) {
  const { t } = useTranslation();
  return (
    <>
      {schedulingWarnings(metadata, spec).map(w => (
        <Alert key={w} severity="warning">
          {t(w)}
        </Alert>
      ))}
    </>
  );
}

export function AffectedResources({
  hub,
  namespace,
  name,
  removed = [],
  added = [],
  selected,
  creating,
}: {
  hub: string;
  namespace: string;
  name: string;
  removed?: string[];
  added?: string[];
  selected?: Set<string>;
  creating?: boolean;
}) {
  const { t } = useTranslation();
  const enabled =
    gateEnabled(useHubManager(hub), 'workConfiguration', 'ManifestWorkReplicaSet') !== false;
  const clusters = [hub];
  const scope = { clusters, namespace };
  const replicas = scopedList(ManifestWorkReplicaSet.useList(scope), hub);
  const addons = scopedList(ClusterManagementAddOn.useList({ clusters }));
  const policies = scopedList(Policy.useList(scope), hub);
  const bindings = scopedList(PlacementBinding.useList(scope), hub);
  const sets = scopedList(PolicySet.useList(scope), hub);
  const subjects = readableItems(bindings).flatMap(b => {
    const ref = b.jsonData.placementRef;
    return ref?.apiGroup === clusterGroup && ref.kind === 'Placement' && ref.name === name
      ? list(b.jsonData.subjects).filter(s => s.apiGroup === policyGroup)
      : [];
  });
  const governed = new Set(
    subjects.flatMap(s =>
      s.kind === 'Policy'
        ? [s.name]
        : s.kind === 'PolicySet'
        ? list<string>(
            readableItems(sets).find(p => p.metadata.name === s.name)?.jsonData.spec?.policies
          )
        : []
    )
  );
  const consumers = {
    ManifestWorkReplicaSet: readableItems(replicas).filter(r =>
      r.placementRefs.some(p => p.name === name)
    ),
    Policy: readableItems(policies).filter(
      p =>
        !p.metadata.labels?.[rootPolicyLabel] &&
        (governed.has(p.metadata.name) ||
          list(p.jsonData.status?.placement).some(r => r.placement === name))
    ),
    ClusterManagementAddOn: readableItems(addons).filter(a =>
      list(a.jsonData.spec?.installStrategy?.placements).some(
        p => p.namespace === namespace && p.name === name
      )
    ),
  };
  const results: Record<string, ResourceListResult<unknown>> = {
    ManifestWorkReplicaSet: replicas,
    ClusterManagementAddOn: addons,
    Policy: policies,
    PlacementBinding: bindings,
    PolicySet: sets,
  };
  return (
    <>
      <h4>{t('Affected distributions')}</h4>
      <SourceStates results={results} />
      {Object.entries(consumers).map(([kind, items]) => (
        <div key={kind}>
          {kind} (
          {[results[kind], ...(kind === 'Policy' ? [sets, bindings] : [])].some(
            r => r.error || isResourceListLoading(r)
          )
            ? t('Unknown')
            : items.length}
          ){' '}
          {items.map(item => (
            <Link key={item.metadata.name} kubeObject={item}>
              {' ' + item.metadata.name + ' '}
            </Link>
          ))}
        </div>
      ))}
      <GitOpsImpact hub={hub} targets={[{ name, namespace, clusters: [...added, ...removed] }]} />
      {selected && (removed.length > 0 || added.length > 0) && (
        <PlacementTargetChanges
          hub={hub}
          namespace={namespace}
          name={name}
          selected={selected}
          creating={creating}
          removed={removed}
          added={added}
        />
      )}
      {enabled && !!removed.length && !!consumers.ManifestWorkReplicaSet.length && (
        <DeletionImpact
          hub={hub}
          removal={{
            namespace,
            clusters: removed,
            placements: [name],
            owners: consumers.ManifestWorkReplicaSet.map(r => r.metadata.name),
          }}
        />
      )}
    </>
  );
}
