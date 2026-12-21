import { failedInstallationStates, installationHealth } from '../addons/configuration';
import { ClusterDiscoveryOrigin, inventoryGroup } from '../clusters/clusterProfile';
import { permissionStatus } from '../clusters/permissionStatus';
import { conditionToStatus } from '../common/conditionStatus';
import {
  currentConditions,
  workFeedbackFailures,
  workSeverity,
  workState,
} from '../manifestwork/status';

export { clusterLabel, inventoryGroup } from '../clusters/clusterProfile';

export const aboutGroup = 'about.k8s.io';
export const clusterGroup = 'cluster.open-cluster-management.io';
export const workGroup = 'work.open-cluster-management.io';
export const addonGroup = 'addon.open-cluster-management.io';
export const policyGroup = 'policy.open-cluster-management.io';
export const appsGroup = 'apps.open-cluster-management.io';
export const fleetGroup = 'fleetconfig.open-cluster-management.io';
export const operatorGroup = 'operator.open-cluster-management.io';
export const placementLabel = clusterGroup + '/placement';
export const clusterSetLabel = clusterGroup + '/clusterset';
export const decisionGroupNameLabel = clusterGroup + '/decision-group-name';
export const decisionGroupIndexLabel = clusterGroup + '/decision-group-index';
export const rootPolicyLabel = policyGroup + '/root-policy';
export const policyClusterLabel = policyGroup + '/cluster-name';

export interface ResourceType {
  apiVersion: string;
  group: string;
  kind: string;
  resource: string;
  namespaced: boolean;
  watchable?: boolean;
}

// Custom resource fields follow the served version of the installed CRD.
export interface ResourceObject {
  metadata: {
    uid: string;
    resourceVersion?: string;
    generation?: number;
    deletionTimestamp?: string;
    finalizers?: string[];
    name: string;
    namespace?: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
    ownerReferences?: { apiVersion: string; kind: string; name: string; uid: string }[];
  };
  [field: string]: any;
}

export interface MapResource {
  cluster: string;
  onHub?: boolean;
  type: ResourceType;
  object: ResourceObject;
}

export interface ObjectRef {
  group: string;
  kind?: string;
  resource?: string;
  name: string;
  namespace?: string;
  uid?: string;
}

export interface ClusterConnection {
  name: string;
  selected: boolean;
  server?: string;
  hubHash?: string;
  namespaces: string[];
  noNamespaces?: boolean;
  origin?: ClusterDiscoveryOrigin;
}

export function apiGroup(apiVersion = '') {
  return apiVersion.includes('/') ? apiVersion.split('/')[0] : '';
}

/** Whether a Headlamp resource class serves this API group, under any of its versions. */
export function servesGroup(cls: { apiVersion: string | string[] }, group: string) {
  return [cls.apiVersion].flat().some(version => apiGroup(version) === group);
}

export function isInventoryResource(type: Pick<ResourceType, 'group' | 'kind'>) {
  return (
    (type.group === aboutGroup && type.kind === 'ClusterProperty') ||
    type.group.endsWith('.open-cluster-management.io') ||
    type.group === 'open-cluster-management.io' ||
    (type.group === inventoryGroup && ['ClusterProfile', 'PlacementDecision'].includes(type.kind))
  );
}

export function isType(item: MapResource, group: string, kind: string) {
  return item.type.group === group && item.type.kind === kind;
}

/** Whether a Klusterlet deploy mode runs the agent on a hosting cluster. */
export function isHostedMode(mode?: string) {
  return ['Hosted', 'SingletonHosted'].includes(mode);
}

export function isHosted(item: MapResource) {
  return item.type.group === operatorGroup && isHostedMode(item.object.spec?.deployOption?.mode);
}

export function list<T = Record<string, any>>(value: unknown): T[] {
  return Array.isArray(value) ? value.filter(item => item !== null && item !== undefined) : [];
}

/** The managed cluster that a cluster claims to host its agents on. */
export function hostingClusterClaim(claims: unknown): string | undefined {
  return list(claims).find(c => c.name === 'hosting-cluster.open-cluster-management.io')?.value;
}

export function refFromObject(object: Record<string, any>): ObjectRef {
  return {
    group: apiGroup(object.apiVersion),
    kind: object.kind,
    name: object.metadata?.name,
    namespace: object.metadata?.namespace,
  };
}

export function matchesSelector(labels: Record<string, string>, selector?: Record<string, any>) {
  if (!selector) return false;
  if (!Object.entries(selector.matchLabels ?? {}).every(([key, value]) => labels[key] === value))
    return false;
  return list(selector.matchExpressions).every(({ key, operator, values }) => {
    const present = Object.prototype.hasOwnProperty.call(labels, key);
    switch (operator) {
      case 'In':
        return present && list<string>(values).includes(labels[key]);
      case 'NotIn':
        return !present || !list<string>(values).includes(labels[key]);
      case 'Exists':
        return present;
      case 'DoesNotExist':
        return !present;
      default:
        return false;
    }
  });
}

export function clusterSetSelectorType(set: ResourceObject): string {
  return set.spec?.clusterSelector?.selectorType || 'ExclusiveClusterSetLabel';
}

export function clusterSetContains(set: ResourceObject, member: ResourceObject) {
  const labels = member.metadata.labels ?? {};
  const selectorType = clusterSetSelectorType(set);
  if (selectorType === 'LabelSelector')
    return matchesSelector(labels, set.spec?.clusterSelector?.labelSelector);
  return (
    selectorType === 'ExclusiveClusterSetLabel' && labels[clusterSetLabel] === set.metadata.name
  );
}

export function delegatedScheduling(metadata: { annotations?: Record<string, string> }) {
  return metadata.annotations?.[clusterGroup + '/experimental-scheduling-disable'] === 'true';
}

/** Condition reasons that report ongoing work rather than a failure, by condition type. */
export const progressingReasons: Record<string, string> = {
  ManifestworkApplied: 'Processing',
  PlacementRolledOut: 'Progressing',
};

export function statusOf(item?: MapResource) {
  // Built-in kinds retain Headlamp's own semantics (e.g. a completed Pod is healthy).
  if (!item || !isInventoryResource(item.type)) return;
  if (isType(item, workGroup, 'ManifestWork')) {
    const severity = workSeverity(workState(item.object));
    return severity === 'success' && workFeedbackFailures(item.object).length
      ? 'warning'
      : severity;
  }
  if (isType(item, 'rbac.open-cluster-management.io', 'ClusterPermission')) {
    const { applied, problems } = permissionStatus(item.object);
    return problems.length
      ? 'error'
      : applied && !item.object.metadata.deletionTimestamp
      ? 'success'
      : 'warning';
  }
  const status = item.object.status;
  const installation = isType(item, addonGroup, 'ManagedClusterAddOn')
    ? installationHealth(status)
    : undefined;
  const replicaSet = isType(item, workGroup, 'ManifestWorkReplicaSet');
  const conditions = replicaSet ? currentConditions(item.object) : list(status?.conditions);
  if (isType(item, fleetGroup, 'Hub') || isType(item, fleetGroup, 'Spoke')) {
    if (status?.phase === 'Unhealthy') return 'error';
    if (status?.phase !== 'Running' || item.object.metadata.deletionTimestamp) return 'warning';
    return list(status.conditions).some(c => c.wantStatus && c.wantStatus !== c.status)
      ? 'error'
      : 'success';
  }
  const operator =
    isType(item, operatorGroup, 'ClusterManager') || isType(item, operatorGroup, 'Klusterlet');
  const healthyConditions = ['Available', 'ManagedClusterConditionAvailable', 'Ready', 'Applied'];
  if (isType(item, 'authentication.open-cluster-management.io', 'ManagedServiceAccount'))
    healthyConditions.push('TokenReported');
  if (isType(item, clusterGroup, 'Placement')) healthyConditions.push('PlacementSatisfied');
  if (replicaSet)
    healthyConditions.push('PlacementVerified', 'PlacementRolledOut', 'ManifestworkApplied');
  const states = conditions
    .filter(c => healthyConditions.includes(c.type))
    .map(c => conditionToStatus(c.status, c.reason, progressingReasons[c.type]));
  if (
    status?.compliant === 'NonCompliant' ||
    failedInstallationStates.includes(installation?.state) ||
    states.includes('error') ||
    conditions.some(
      c =>
        c.status === 'True' &&
        (['Degraded', 'PlacementMisconfigured'].includes(c.type) ||
          (operator && c.type?.endsWith('Degraded')))
    )
  )
    return 'error';
  if (
    (isType(item, policyGroup, 'Policy') &&
      (item.object.spec?.disabled || status?.compliant !== 'Compliant')) ||
    (isType(item, clusterGroup, 'Placement') &&
      (delegatedScheduling(item.object.metadata) ||
        item.object.spec?.spreadPolicy?.spreadConstraints?.length)) ||
    (installation && installation.state !== 'Available') ||
    states.some(state => state === 'warning' || state === 'unknown') ||
    conditions.some(c => c.status === 'Unknown')
  )
    return 'warning';
  if (status?.compliant === 'Compliant' || states.includes('success')) return 'success';
  // Headlamp's graph uses success for an unspecified status and has no unknown severity.
  if (
    isType(item, clusterGroup, 'Placement') ||
    isType(item, clusterGroup, 'ManagedCluster') ||
    operator ||
    replicaSet ||
    isType(item, addonGroup, 'ManagedClusterAddOn')
  )
    return 'warning';
}

export function isTransientRead(status?: number) {
  return !status || [408, 410, 429].includes(status) || status >= 500;
}
