import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { installNamespace } from '../addons/configuration';
import { isHostedMode } from '../map/resources';

const { KubeObject } = K8s.cluster;

// --- Hub Operator ---

export class ClusterManager extends KubeObject {
  static kind = 'ClusterManager';
  static get detailsRoute() {
    return 'ocm-clustermanager-detail';
  }
  static apiName = 'clustermanagers';
  static apiVersion = 'operator.open-cluster-management.io/v1';
  static isNamespaced = false;

  get featureGates(): Array<{ component: string; feature: string; mode: string }> {
    const gates: Array<{ component: string; feature: string; mode: string }> = [];
    const spec = this.jsonData.spec ?? {};
    const sections: Record<string, string> = {
      registrationConfiguration: 'Registration',
      workConfiguration: 'Work',
      placementConfiguration: 'Placement',
      serverConfiguration: 'Server',
      addOnManagerConfiguration: 'Add-on Manager',
    };
    for (const [key, label] of Object.entries(sections)) {
      const fgs = spec[key]?.featureGates ?? [];
      for (const fg of fgs) {
        gates.push({ component: label, feature: fg.feature, mode: fg.mode });
      }
    }
    return gates;
  }
}

// --- Cluster Inventory ---

export class ManagedCluster extends KubeObject {
  static kind = 'ManagedCluster';
  static get detailsRoute() {
    return 'ocm-cluster-detail';
  }
  static get listRoute() {
    return 'ocm-clusters';
  }
  static apiName = 'managedclusters';
  static apiVersion = 'cluster.open-cluster-management.io/v1';
  static isNamespaced = false;

  get kubernetesVersion(): string {
    return this.jsonData.status?.version?.kubernetes ?? '';
  }

  get cpuCapacity(): string {
    return this.jsonData.status?.capacity?.cpu ?? '';
  }

  get memoryCapacity(): string {
    return this.jsonData.status?.capacity?.memory ?? '';
  }

  get clusterClaims(): Array<{ name: string; value: string }> {
    return this.jsonData.status?.clusterClaims ?? [];
  }
}

export class ManagedClusterSet extends KubeObject {
  static kind = 'ManagedClusterSet';
  static get detailsRoute() {
    return 'ocm-managedclusterset-detail';
  }
  static apiName = 'managedclustersets';
  static apiVersion = 'cluster.open-cluster-management.io/v1beta2';
  static isNamespaced = false;
}

export class ManagedClusterSetBinding extends KubeObject {
  static kind = 'ManagedClusterSetBinding';
  static apiName = 'managedclustersetbindings';
  static apiVersion = 'cluster.open-cluster-management.io/v1beta2';
  static isNamespaced = true;
}

// --- Placements ---

export class Placement extends KubeObject {
  static kind = 'Placement';
  static get detailsRoute() {
    return 'ocm-placement-detail';
  }
  static get listRoute() {
    return 'ocm-placements';
  }
  static apiName = 'placements';
  static apiVersion = 'cluster.open-cluster-management.io/v1beta1';
  static isNamespaced = true;

  get numberOfSelectedClusters(): number {
    return this.jsonData.status?.numberOfSelectedClusters ?? 0;
  }
}

export class AddOnPlacementScore extends KubeObject {
  static kind = 'AddOnPlacementScore';
  static apiName = 'addonplacementscores';
  static apiVersion = 'cluster.open-cluster-management.io/v1alpha1';
  static isNamespaced = true;

  get scores(): { name: string; value: number }[] {
    return this.jsonData.status?.scores ?? [];
  }
}

export class PlacementDecision extends KubeObject {
  static kind = 'PlacementDecision';
  static apiName = 'placementdecisions';
  static apiVersion = 'cluster.open-cluster-management.io/v1beta1';
  static isNamespaced = true;

  get decisions(): Array<{ clusterName: string; reason: string; score?: number }> | undefined {
    return this.jsonData.status?.decisions;
  }
}

export class SIGPlacementDecision extends KubeObject {
  static kind = 'PlacementDecision';
  static apiName = 'placementdecisions';
  static apiVersion = 'multicluster.x-k8s.io/v1alpha2';
  static isNamespaced = true;
}

export class AddOnTemplate extends KubeObject {
  static kind = 'AddOnTemplate';
  static apiName = 'addontemplates';
  // Both the clusteradm bundle and the current OCM CRD serve this storage version.
  static apiVersion = 'addon.open-cluster-management.io/v1alpha1';
  static isNamespaced = false;
  static get detailsRoute() {
    return 'ocm-addontemplate-detail';
  }
}

export class AddOnDeploymentConfig extends KubeObject {
  static kind = 'AddOnDeploymentConfig';
  static apiName = 'addondeploymentconfigs';
  static apiVersion = 'addon.open-cluster-management.io/v1beta1';
  static isNamespaced = true;
  static get detailsRoute() {
    return 'ocm-addondeploymentconfig-detail';
  }
}

export class ClusterProfile extends KubeObject {
  static kind = 'ClusterProfile';
  static apiName = 'clusterprofiles';
  static apiVersion = 'multicluster.x-k8s.io/v1alpha1';
  static isNamespaced = true;
  static get detailsRoute() {
    return 'ocm-clusterprofile-detail';
  }
}

export class ConfigurationPolicy extends KubeObject {
  static kind = 'ConfigurationPolicy';
  static apiName = 'configurationpolicies';
  static apiVersion = 'policy.open-cluster-management.io/v1';
  static isNamespaced = true;
}
// --- Addons ---

export class ManagedClusterAddOn extends KubeObject {
  static kind = 'ManagedClusterAddOn';
  static apiName = 'managedclusteraddons';
  static apiVersion = 'addon.open-cluster-management.io/v1beta1';
  static isNamespaced = true;

  get installNamespace(): string {
    return installNamespace(this) || '-';
  }
}

export class ClusterManagementAddOn extends KubeObject {
  static kind = 'ClusterManagementAddOn';
  static get detailsRoute() {
    return 'ocm-addon-detail';
  }
  static get listRoute() {
    return 'ocm-addons';
  }
  static apiName = 'clustermanagementaddons';
  static apiVersion = 'addon.open-cluster-management.io/v1beta1';
  static isNamespaced = false;

  get displayName(): string {
    return this.jsonData.spec?.addOnMeta?.displayName ?? this.metadata.name;
  }

  get description(): string {
    return this.jsonData.spec?.addOnMeta?.description ?? '';
  }

  get installStrategy(): string {
    return this.jsonData.spec?.installStrategy?.type ?? 'Manual';
  }
}

// --- Governance / Policy ---

export class Policy extends KubeObject {
  static kind = 'Policy';
  static get detailsRoute() {
    return 'ocm-policy-detail';
  }
  static get listRoute() {
    return 'ocm-policies';
  }
  static apiName = 'policies';
  static apiVersion = 'policy.open-cluster-management.io/v1';
  static isNamespaced = true;

  get complianceState(): string {
    if (this.jsonData.spec?.disabled) return 'Disabled';
    return this.jsonData.status?.compliant || 'Unknown';
  }
}

export class PlacementBinding extends KubeObject {
  static kind = 'PlacementBinding';
  static get detailsRoute() {
    return 'ocm-placementbinding-detail';
  }
  static apiName = 'placementbindings';
  static apiVersion = 'policy.open-cluster-management.io/v1';
  static isNamespaced = true;
}

export class PolicySet extends KubeObject {
  static kind = 'PolicySet';
  static get detailsRoute() {
    return 'ocm-policyset-detail';
  }
  static apiName = 'policysets';
  static apiVersion = 'policy.open-cluster-management.io/v1beta1';
  static isNamespaced = true;
}

// --- Work ---

export class ManifestWork extends KubeObject {
  static kind = 'ManifestWork';
  static get detailsRoute() {
    return 'ocm-manifestwork-detail';
  }
  static get listRoute() {
    return 'ocm-manifestwork';
  }
  static apiName = 'manifestworks';
  static apiVersion = 'work.open-cluster-management.io/v1';
  static isNamespaced = true;

  get manifestCount(): number {
    return this.jsonData.spec?.workload?.manifests?.length ?? 0;
  }

  get manifests(): Manifest[] {
    return this.jsonData.spec?.workload?.manifests ?? [];
  }
}

/** A Kubernetes object that a ManifestWork applies to its cluster. */
export interface Manifest {
  apiVersion: string;
  kind: string;
  metadata: { name: string; namespace?: string };
}

/** Totals of the ManifestWorks a ManifestWorkReplicaSet created. */
export interface ReplicaSetSummary {
  desiredTotal?: number;
  updated?: number;
  progressing?: number;
  degraded?: number;
  total?: number;
  applied?: number;
  available?: number;
}

interface RolloutSettings {
  mandatoryDecisionGroups?: { groupName?: string; groupIndex?: number }[];
  maxConcurrency?: string | number;
  progressDeadline?: string;
  maxFailures?: string | number;
  minSuccessTime?: string;
}
export interface RolloutStrategy {
  type?: string;
  all?: RolloutSettings;
  progressive?: RolloutSettings;
  progressivePerGroup?: RolloutSettings;
}

export class ManifestWorkReplicaSet extends KubeObject {
  static kind = 'ManifestWorkReplicaSet';
  static get detailsRoute() {
    return 'ocm-manifestworkreplicaset-detail';
  }
  static get listRoute() {
    return 'ocm-manifestworkreplicasets';
  }
  static apiName = 'manifestworkreplicasets';
  static apiVersion = 'work.open-cluster-management.io/v1alpha1';
  static isNamespaced = true;

  get placementRefs(): Array<{ name: string; rolloutStrategy?: RolloutStrategy }> {
    return this.jsonData.spec?.placementRefs ?? [];
  }

  get manifests(): Manifest[] {
    return this.jsonData.spec?.manifestWorkTemplate?.workload?.manifests ?? [];
  }

  get summary(): ReplicaSetSummary {
    return this.jsonData.status?.summary ?? {};
  }

  get placementSummaries(): Array<{
    name: string;
    availableDecisionGroups?: string;
    summary?: ReplicaSetSummary;
  }> {
    return this.jsonData.status?.placementSummary ?? [];
  }
}

// --- Managed Cluster (Spoke) Resources ---

export class Klusterlet extends KubeObject {
  static kind = 'Klusterlet';
  static apiName = 'klusterlets';
  static apiVersion = 'operator.open-cluster-management.io/v1';
  static isNamespaced = false;
  static readonly defaultAgentNamespace = 'open-cluster-management-agent';

  get deployMode(): string {
    return this.jsonData.spec?.deployOption?.mode ?? 'Default';
  }

  get clusterName(): string {
    return this.jsonData.spec?.clusterName ?? '';
  }

  get agentNamespace(): string {
    if (isHostedMode(this.deployMode)) return this.metadata.name;
    return this.jsonData.spec?.namespace || Klusterlet.defaultAgentNamespace;
  }
}

export class ClusterClaim extends KubeObject {
  static kind = 'ClusterClaim';
  static apiName = 'clusterclaims';
  static apiVersion = 'cluster.open-cluster-management.io/v1alpha1';
  static isNamespaced = false;

  get claimValue(): string {
    return this.jsonData.spec?.value ?? '';
  }
}

export class ClusterProperty extends KubeObject {
  static kind = 'ClusterProperty';
  static apiName = 'clusterproperties';
  static apiVersion = 'about.k8s.io/v1alpha1';
  static isNamespaced = false;

  get claimValue(): string {
    return this.jsonData.spec?.value ?? '';
  }
}

export class AppliedManifestWork extends KubeObject {
  static kind = 'AppliedManifestWork';
  static get detailsRoute() {
    return 'ocm-appliedmanifestwork-detail';
  }
  static apiName = 'appliedmanifestworks';
  static apiVersion = 'work.open-cluster-management.io/v1';
  static isNamespaced = false;

  get hubHash(): string {
    return this.jsonData.spec?.hubHash ?? '';
  }

  get appliedResources(): Array<{
    uid?: string;
    group: string;
    version: string;
    resource: string;
    name: string;
    namespace: string;
  }> {
    return this.jsonData.status?.appliedResources ?? [];
  }
}

export class ManagedServiceAccount extends KubeObject {
  static kind = 'ManagedServiceAccount';
  static get detailsRoute() {
    return 'ocm-managedserviceaccount-detail';
  }
  static apiName = 'managedserviceaccounts';
  static apiVersion = 'authentication.open-cluster-management.io/v1beta1';
  static isNamespaced = true;
}

export class ClusterPermission extends KubeObject {
  static kind = 'ClusterPermission';
  static get detailsRoute() {
    return 'ocm-clusterpermission-detail';
  }
  static apiName = 'clusterpermissions';
  static apiVersion = 'rbac.open-cluster-management.io/v1alpha1';
  static isNamespaced = true;
}

export class RegistrationRequest extends KubeObject {
  static kind = 'CertificateSigningRequest';
  static apiName = 'certificatesigningrequests';
  static apiVersion = 'certificates.k8s.io/v1';
  static isNamespaced = false;
}

export class OperatorPolicy extends KubeObject {
  static kind = 'OperatorPolicy';
  static apiName = 'operatorpolicies';
  static apiVersion = 'policy.open-cluster-management.io/v1beta1';
  static isNamespaced = true;
}
export class FleetHub extends KubeObject {
  static kind = 'Hub';
  static apiName = 'hubs';
  static apiVersion = 'fleetconfig.open-cluster-management.io/v1beta1';
  static isNamespaced = true;
}
export class FleetSpoke extends KubeObject {
  static kind = 'Spoke';
  static apiName = 'spokes';
  static apiVersion = FleetHub.apiVersion;
  static isNamespaced = true;
}
export class GitOpsCluster extends KubeObject {
  static kind = 'GitOpsCluster';
  static apiName = 'gitopsclusters';
  static apiVersion = 'apps.open-cluster-management.io/v1beta1';
  static isNamespaced = true;
}
export class ApplicationSet extends KubeObject {
  static kind = 'ApplicationSet';
  static apiName = 'applicationsets';
  static apiVersion = 'argoproj.io/v1alpha1';
  static isNamespaced = true;
}
export class Application extends KubeObject {
  static kind = 'Application';
  static apiName = 'applications';
  static apiVersion = ApplicationSet.apiVersion;
  static isNamespaced = true;
}
export class ArgoRollout extends KubeObject {
  static kind = 'Rollout';
  static apiName = 'rollouts';
  static apiVersion = ApplicationSet.apiVersion;
  static isNamespaced = true;
}
export class MulticlusterApplicationSetReport extends KubeObject {
  static kind = 'MulticlusterApplicationSetReport';
  static apiName = 'multiclusterapplicationsetreports';
  static apiVersion = 'apps.open-cluster-management.io/v1alpha1';
  static isNamespaced = true;
}
export class PolicyAutomation extends KubeObject {
  static kind = 'PolicyAutomation';
  static apiName = 'policyautomations';
  static apiVersion = 'policy.open-cluster-management.io/v1beta1';
  static isNamespaced = true;
}
export class AnsibleJob extends KubeObject {
  static kind = 'AnsibleJob';
  static apiName = 'ansiblejobs';
  static apiVersion = 'tower.ansible.com/v1alpha1';
  static isNamespaced = true;
}
export class ManagedProxyConfiguration extends KubeObject {
  static kind = 'ManagedProxyConfiguration';
  static apiName = 'managedproxyconfigurations';
  static apiVersion = 'proxy.open-cluster-management.io/v1alpha1';
  static isNamespaced = false;
}

export class CoreEvent extends KubeObject {
  static kind = 'Event';
  static isNamespaced = true;
  static apiVersion = 'v1';
  static apiName = 'events';
}
export class EndpointSlice extends KubeObject {
  static kind = 'EndpointSlice';
  static isNamespaced = true;
  static apiVersion = 'discovery.k8s.io/v1';
  static apiName = 'endpointslices';
}

export class ValidatingWebhooks extends KubeObject {
  static kind = 'ValidatingWebhookConfiguration';
  static isNamespaced = false;
  static apiVersion = 'admissionregistration.k8s.io/v1';
  static apiName = 'validatingwebhookconfigurations';
}
export class MutatingWebhooks extends KubeObject {
  static kind = 'MutatingWebhookConfiguration';
  static isNamespaced = false;
  static apiVersion = 'admissionregistration.k8s.io/v1';
  static apiName = 'mutatingwebhookconfigurations';
}
