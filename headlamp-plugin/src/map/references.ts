import { isConfigName } from '../addons/configuration';
import { isOCMManagedProfile } from '../clusters/clusterProfile';
import { managedAccountNames, permissionRows } from '../clusters/permissions';
import { replicaSetOf } from '../manifestworkreplicaset/owner';
import {
  addonGroup,
  apiGroup,
  appsGroup,
  clusterGroup,
  clusterLabel,
  fleetGroup,
  inventoryGroup,
  list,
  MapResource,
  matchesSelector,
  ObjectRef,
  operatorGroup,
  placementLabel,
  policyClusterLabel,
  policyGroup,
  refFromObject,
  ResourceObject,
  rootPolicyLabel,
  workGroup,
} from './resources';

export interface ResourceReference extends ObjectRef {
  relation: string;
  incoming?: boolean;
}

const rbac = 'rbac.authorization.k8s.io';

export function applicationGenerators(generators: unknown): Record<string, any>[] {
  return list(generators).flatMap(generator => [
    generator,
    ...applicationGenerators(generator.matrix?.generators),
    ...applicationGenerators(generator.merge?.generators),
  ]);
}

export function decisionGenerators(generators: unknown): Record<string, any>[] {
  return applicationGenerators(generators)
    .map(g => g.clusterDecisionResource)
    .filter(Boolean);
}

/** Whether a decision generator's ConfigMap reads OCM PlacementDecisions. */
export function isPlacementGenerator(data?: Record<string, string>) {
  return apiGroup(data?.apiVersion) === clusterGroup && data?.kind === 'placementdecisions';
}

/** Whether a decision generator, by name or else by labels, reads this decision object. */
export function selectsDecision(
  generator: Record<string, any>,
  decision: { metadata: { name: string; labels?: Record<string, string> } }
) {
  return generator.name
    ? decision.metadata.name === generator.name
    : matchesSelector(decision.metadata.labels ?? {}, generator.labelSelector ?? {});
}

export function addonConfigurationReferences(
  entries: unknown,
  directRelation = 'Uses configuration'
) {
  const references = new Map<
    string,
    { ref: ObjectRef; relations: Set<string>; hashes: Set<string> }
  >();
  function collect(ref: ObjectRef & { specHash?: string }, relation: string) {
    if (!isConfigName(ref.name) || (!ref.kind && !ref.resource)) return;
    const key = JSON.stringify([ref.group, ref.resource, ref.kind, ref.namespace || '', ref.name]);
    const entry = references.get(key) ?? {
      ref,
      relations: new Set<string>(),
      hashes: new Set<string>(),
    };
    if (
      ref.specHash &&
      (relation === 'Desired configuration' || relation === 'Applied configuration')
    )
      entry.hashes.add(ref.specHash);
    entry.relations.add(relation);
    references.set(key, entry);
  }
  for (const config of list(entries)) {
    for (const [field, relation] of [
      ['defaultConfig', 'Default configuration'],
      ['desiredConfig', 'Desired configuration'],
      ['lastAppliedConfig', 'Applied configuration'],
      ['lastKnownGoodConfig', 'Last known good configuration'],
    ]) {
      const ref = config[field];
      if (ref?.name) collect({ group: config.group, resource: config.resource, ...ref }, relation);
    }
    if (config.name) collect(config as ObjectRef, directRelation);
  }
  return [...references.values()].map(({ ref, relations, hashes }): ResourceReference => {
    const desired = relations.has('Desired configuration');
    const applied = relations.has('Applied configuration');
    const relation =
      desired && applied && hashes.size > 1
        ? 'Configuration update pending'
        : relations.has('Default configuration')
        ? 'Default configuration'
        : desired && applied
        ? 'Desired and applied configuration'
        : applied
        ? 'Applied configuration'
        : desired
        ? 'Desired configuration'
        : [...relations].find(value => value !== directRelation) ?? directRelation;
    return { ...ref, relation };
  });
}

/** Entries of a ClusterManagementAddOn that apply to every installation. */
export function defaultConfigEntries({ spec, status }: Partial<ResourceObject>) {
  return [
    ...list(spec?.defaultConfigs),
    ...list(spec?.supportedConfigs),
    ...list(status?.defaultConfigReferences),
  ];
}

/** Entries of one ManagedClusterAddOn installation. */
export function installationConfigEntries({ spec, status }: Partial<ResourceObject>) {
  return [...list(spec?.configs), ...list(status?.configReferences)];
}

const pullLabel = appsGroup + '/pull-to-ocm-managed-cluster';
const pullValues = ['true', 'True', 'TRUE', 't', 'T', '1'];
export const pullApplicationSelector = pullLabel + ' in (' + pullValues.join(',') + ')';

export function pullApplication(labels?: Record<string, string>) {
  return pullValues.includes(labels?.[pullLabel]);
}

/** References whose destination is on the same API server as the source. */
export function localReferences({ type, object }: MapResource) {
  const { metadata, spec = {}, status = {} } = object;
  const { name, namespace, labels = {}, annotations = {} } = metadata;
  const refs: ResourceReference[] = [];
  function add(ref: ObjectRef, relation: string, incoming = false) {
    if (ref.name && (ref.kind || ref.resource)) refs.push({ ...ref, relation, incoming });
  }
  function named(
    group: string,
    kind: string,
    target: string,
    ns: string | undefined,
    relation: string,
    incoming = false
  ) {
    add({ group, kind, name: target, namespace: ns }, relation, incoming);
  }
  function configs(entries: unknown, directRelation = 'Uses configuration') {
    for (const { relation, ...ref } of addonConfigurationReferences(entries, directRelation))
      add(ref, relation);
  }
  for (const owner of metadata.ownerReferences ?? []) {
    // Resolve namespaced owners in the child's namespace, cluster-scoped owners at cluster scope.
    add(
      {
        group: apiGroup(owner.apiVersion),
        kind: owner.kind,
        name: owner.name,
        namespace,
        uid: owner.uid,
      },
      'Owns',
      true
    );
  }
  if (labels['open-cluster-management.io/addon-name']) {
    named(
      addonGroup,
      'ManagedClusterAddOn',
      labels['open-cluster-management.io/addon-name'],
      labels['open-cluster-management.io/addon-namespace'] || namespace || labels[clusterLabel],
      'Manages',
      true
    );
  }
  const subscription = annotations[appsGroup + '/hosting-subscription']?.split('/');
  if (subscription?.length === 2)
    named(appsGroup, 'Subscription', subscription[1], subscription[0], 'Deploys', true);
  if (
    labels[clusterLabel] &&
    (type.group === 'certificates.k8s.io' || type.group === 'coordination.k8s.io')
  ) {
    named(
      clusterGroup,
      'ManagedCluster',
      labels[clusterLabel],
      undefined,
      'Registration resource',
      true
    );
  }
  switch (type.group + '/' + type.kind) {
    case inventoryGroup + '/ClusterProfile':
      if (isOCMManagedProfile(labels))
        named(
          clusterGroup,
          'ManagedCluster',
          labels[clusterLabel],
          undefined,
          'Publishes profile',
          true
        );
      break;
    case inventoryGroup + '/PlacementDecision':
      for (const { clusterProfileRef } of list(object.decisions)) {
        if (clusterProfileRef)
          named(
            inventoryGroup,
            'ClusterProfile',
            clusterProfileRef.name,
            clusterProfileRef.namespace || namespace,
            'Selects profile'
          );
      }
      break;
    case clusterGroup + '/ManagedCluster':
      for (const claim of list(status.clusterClaims)) {
        if (claim.name === 'hosting-cluster.open-cluster-management.io')
          named(clusterGroup, 'ManagedCluster', claim.value, undefined, 'Hosted on');
      }
      break;
    case clusterGroup + '/ManagedClusterSetBinding':
      named(
        clusterGroup,
        'ManagedClusterSet',
        spec.clusterSet,
        undefined,
        'Bound into namespace',
        true
      );
      break;
    case clusterGroup + '/PlacementDecision':
      named(
        clusterGroup,
        'Placement',
        labels[placementLabel],
        namespace,
        'Produces decisions',
        true
      );
      for (const decision of list(status.decisions))
        named(clusterGroup, 'ManagedCluster', decision.clusterName, undefined, 'Selects cluster');
      break;
    case workGroup + '/ManifestWorkReplicaSet':
      for (const p of list(spec.placementRefs))
        named(clusterGroup, 'Placement', p.name, namespace, 'Uses placement');
      break;
    case workGroup + '/ManifestWork': {
      const owner = replicaSetOf({ metadata });
      if (owner)
        named(
          workGroup,
          'ManifestWorkReplicaSet',
          owner.name,
          owner.namespace,
          'Creates work',
          true
        );
      named(clusterGroup, 'ManagedCluster', namespace, undefined, 'Receives work', true);
      const [appSetNs, appSet] = (annotations[appsGroup + '/hosting-applicationset'] || '').split(
        '/'
      );
      named('argoproj.io', 'ApplicationSet', appSet, appSetNs, 'Distributes applications', true);
      named(
        'argoproj.io',
        'Application',
        annotations[appsGroup + '/hub-application-name'],
        annotations[appsGroup + '/hub-application-namespace'],
        'Distributes application',
        true
      );
      break;
    }
    case clusterGroup + '/AddOnPlacementScore':
      named(clusterGroup, 'ManagedCluster', namespace, undefined, 'Reports score', true);
      break;
    case addonGroup + '/ManagedClusterAddOn':
      named(addonGroup, 'ClusterManagementAddOn', name, undefined, 'Installed as', true);
      named(clusterGroup, 'ManagedCluster', namespace, undefined, 'Has add-on', true);
      named(
        clusterGroup,
        'ManagedCluster',
        annotations[addonGroup + '/hosting-cluster-name'],
        undefined,
        'Hosted on'
      );
      configs(installationConfigEntries(object));
      for (const ref of list(status.relatedObjects))
        add(ref as ObjectRef, 'Reports related object');
      break;
    case addonGroup + '/ClusterManagementAddOn':
      for (const dependency of list(spec.dependencies))
        named(
          addonGroup,
          'ClusterManagementAddOn',
          dependency.name,
          undefined,
          dependency.type === 'Optional' ? 'Optional dependency' : 'Required dependency'
        );
      configs(defaultConfigEntries(object), 'Default configuration');
      for (const p of [
        ...list(spec.installStrategy?.placements),
        ...list(status.installProgressions),
      ]) {
        named(clusterGroup, 'Placement', p.name, p.namespace, 'Installs by placement');
        configs(p.configs);
        configs(p.configReferences);
      }
      break;
    case addonGroup + '/AddOnTemplate':
      named(addonGroup, 'ClusterManagementAddOn', spec.addonName, undefined, 'Template for');
      for (const registration of list(spec.registration)) {
        for (const permission of list(registration.kubeClient?.hubPermissions)) {
          named(
            rbac,
            'ClusterRole',
            permission.currentCluster?.clusterRoleName,
            undefined,
            'Grants role'
          );
          const binding = permission.singleNamespace;
          if (binding?.roleRef)
            named(
              rbac,
              binding.roleRef.kind,
              binding.roleRef.name,
              binding.namespace,
              'Grants role'
            );
        }
        const ca = registration.customSigner?.signingCA;
        if (ca) named('', 'Secret', ca.name, ca.namespace, 'Uses signing CA');
      }
      break;
    case operatorGroup + '/ClusterManager':
    case operatorGroup + '/Klusterlet':
      for (const ref of [...list(status.relatedResources), ...list(status.generations)])
        add(ref as ObjectRef, 'Reports related resource');
      break;
    case policyGroup + '/PolicySet':
      for (const policy of list<string>(spec.policies))
        named(policyGroup, 'Policy', policy, namespace, 'Includes policy');
      break;
    case policyGroup + '/PolicyAutomation':
      named(policyGroup, 'Policy', spec.policyRef, namespace, 'Runs automation for');
      named('', 'Secret', spec.automationDef?.secret, namespace, 'Uses credentials');
      break;
    case policyGroup + '/PlacementBinding': {
      const p = object.placementRef;
      if (p) named(p.apiGroup, p.kind, p.name, namespace, 'Uses placement');
      for (const subject of list(object.subjects))
        named(subject.apiGroup, subject.kind, subject.name, namespace, 'Binds policy');
      break;
    }
    case policyGroup + '/Policy': {
      const root = labels[rootPolicyLabel] || '';
      const dot = root.indexOf('.');
      if (dot > 0)
        named(
          policyGroup,
          'Policy',
          root.slice(dot + 1),
          root.slice(0, dot),
          'Replicates policy',
          true
        );
      named(
        clusterGroup,
        'ManagedCluster',
        labels[policyClusterLabel],
        undefined,
        'Receives policy',
        true
      );
      for (const p of list(status.placement))
        named(policyGroup, 'PlacementBinding', p.placementBinding, namespace, 'Bound by');
      for (const c of list(status.status))
        named(
          clusterGroup,
          'ManagedCluster',
          c.clustername ?? c.clusterName,
          undefined,
          'Reports compliance for'
        );
      break;
    }
    case policyGroup + '/OperatorPolicy':
    case policyGroup + '/ConfigurationPolicy':
      for (const related of list(status.relatedObjects)) {
        if (related.object)
          add({ ...refFromObject(related.object), uid: related.properties?.uid }, 'Evaluates');
      }
      break;
    case appsGroup + '/Subscription': {
      for (const channel of [spec.channel, spec.secondaryChannel]) {
        const [ns, target] = typeof channel === 'string' ? channel.split('/') : [];
        named(appsGroup, 'Channel', target, ns, 'Subscribes to');
      }
      const p = spec.placement?.placementRef;
      if (p)
        named(
          p.apiVersion
            ? apiGroup(p.apiVersion)
            : p.kind === 'PlacementRule'
            ? appsGroup
            : clusterGroup,
          p.kind,
          p.name,
          namespace,
          'Uses placement'
        );
      for (const c of list(spec.placement?.clusters))
        named(clusterGroup, 'ManagedCluster', c.name, undefined, 'Targets cluster');
      break;
    }
    case appsGroup + '/PlacementRule':
      for (const c of list(status.decisions))
        named(clusterGroup, 'ManagedCluster', c.clusterName, undefined, 'Selects cluster');
      break;
    case appsGroup + '/SubscriptionStatus': {
      const host = labels[appsGroup + '/hosting-subscription'] || '';
      const dot = host.indexOf('.');
      // This legacy label truncates at 63 characters and can then be ambiguous.
      if (dot > 0 && host.length < 63)
        named(
          appsGroup,
          'Subscription',
          host.slice(dot + 1),
          host.slice(0, dot),
          'Reports subscription',
          true
        );
      named(
        clusterGroup,
        'ManagedCluster',
        labels[appsGroup + '/cluster'],
        undefined,
        'Reports on cluster'
      );
      break;
    }
    case appsGroup + '/SubscriptionReport':
      if (object.reportType === 'Application') {
        named(appsGroup, 'Subscription', name, namespace, 'Reports subscription', true);
        for (const report of list(object.results))
          named(clusterGroup, 'ManagedCluster', report.source, undefined, 'Reports on cluster');
      }
      break;
    case appsGroup + '/MulticlusterApplicationSetReport':
      named('argoproj.io', 'ApplicationSet', name, namespace, 'Reports application set', true);
      for (const report of list(object.statuses?.clusterConditions))
        named(clusterGroup, 'ManagedCluster', report.cluster, undefined, 'Reports on cluster');
      break;
    case 'rbac.open-cluster-management.io/ClusterPermission':
      named(clusterGroup, 'ManagedCluster', namespace, undefined, 'Distributes RBAC to');
      for (const account of managedAccountNames(permissionRows(spec, name))) {
        named(
          'authentication.open-cluster-management.io',
          'ManagedServiceAccount',
          account,
          namespace,
          'Grants permissions to'
        );
      }
      break;
    case appsGroup + '/Channel':
      named('', 'Secret', spec.secretRef?.name, namespace, 'Uses credentials');
      named('', 'ConfigMap', spec.configMapRef?.name, namespace, 'Uses configuration');
      break;
    case 'argoproj.io/ApplicationSet':
      for (const g of decisionGenerators(spec.generators))
        named('', 'ConfigMap', g.configMapRef, namespace, 'Reads decision API configuration');
      break;
    case 'argoproj.io/Application':
      if (pullApplication(labels))
        named(
          clusterGroup,
          'ManagedCluster',
          annotations[appsGroup + '/ocm-managed-cluster'],
          undefined,
          'Targets cluster'
        );
      break;
    case appsGroup + '/GitOpsCluster': {
      const p = spec.placementRef;
      if (p)
        named(apiGroup(p.apiVersion), p.kind, p.name, p.namespace || namespace, 'Uses placement');
      break;
    }
    case 'authentication.open-cluster-management.io/ManagedServiceAccount':
      named(clusterGroup, 'ManagedCluster', namespace, undefined, 'Provides service account', true);
      named('', 'Secret', status.tokenSecretRef?.name, namespace, 'Publishes token to');
      break;
    case 'proxy.open-cluster-management.io/ManagedProxyConfiguration': {
      const server = spec.proxyServer ?? {};
      named(
        '',
        'Service',
        server.inClusterServiceName,
        server.namespace,
        'Configures proxy server'
      );
      for (const secret of Object.values(spec.authentication?.dump?.secrets ?? {})) {
        if (typeof secret === 'string')
          named('', 'Secret', secret, server.namespace, 'Uses signing certificate');
      }
      break;
    }
    case fleetGroup + '/Hub':
    case fleetGroup + '/Spoke':
      if (spec.hubRef)
        named(fleetGroup, 'Hub', spec.hubRef.name, spec.hubRef.namespace, 'Joins hub');
      named('', 'Secret', spec.kubeconfig?.secretReference?.name, namespace, 'Uses kubeconfig');
      for (const values of [spec.clusterManager?.valuesFrom, spec.klusterlet?.valuesFrom]) {
        if (values) named('', 'ConfigMap', values.name, namespace, 'Loads chart values');
      }
      break;
    case rbac + '/RoleBinding':
    case rbac + '/ClusterRoleBinding':
      if (object.roleRef)
        named(rbac, object.roleRef.kind, object.roleRef.name, namespace, 'Grants role');
      for (const s of list(object.subjects))
        if (s.kind === 'ServiceAccount')
          named('', 'ServiceAccount', s.name, s.namespace || namespace, 'Grants permissions to');
      break;
    case '/Pod':
      named('', 'ServiceAccount', spec.serviceAccountName, namespace, 'Runs as');
      named('', 'Node', spec.nodeName, undefined, 'Scheduled on');
      for (const container of [
        ...list(spec.containers),
        ...list(spec.initContainers),
        ...list(spec.ephemeralContainers),
      ]) {
        for (const env of list(container.env)) {
          named(
            '',
            'ConfigMap',
            env.valueFrom?.configMapKeyRef?.name,
            namespace,
            'Reads configuration'
          );
          named('', 'Secret', env.valueFrom?.secretKeyRef?.name, namespace, 'Reads secret');
        }
        for (const src of list(container.envFrom)) {
          named('', 'ConfigMap', src.configMapRef?.name, namespace, 'Reads configuration');
          named('', 'Secret', src.secretRef?.name, namespace, 'Reads secret');
        }
      }
      for (const v of list(spec.volumes)) {
        for (const src of list(v.projected?.sources)) {
          named('', 'ConfigMap', src.configMap?.name, namespace, 'Mounts configuration');
          named('', 'Secret', src.secret?.name, namespace, 'Mounts secret');
        }
        named('', 'ConfigMap', v.configMap?.name, namespace, 'Mounts configuration');
        named('', 'Secret', v.secret?.secretName, namespace, 'Mounts secret');
        named(
          '',
          'PersistentVolumeClaim',
          v.persistentVolumeClaim?.claimName,
          namespace,
          'Mounts claim'
        );
      }
      for (const secret of list(spec.imagePullSecrets))
        named('', 'Secret', secret.name, namespace, 'Pulls images with');
      break;
    case '/ServiceAccount':
      for (const secret of list(object.imagePullSecrets))
        named('', 'Secret', secret.name, namespace, 'Pulls images with');
      for (const secret of list(object.secrets))
        named('', 'Secret', secret.name, namespace, 'References secret');
      break;
    case '/PersistentVolumeClaim':
      named('', 'PersistentVolume', spec.volumeName, undefined, 'Bound to volume');
      named(
        'storage.k8s.io',
        'StorageClass',
        spec.storageClassName,
        undefined,
        'Uses storage class'
      );
      break;
  }
  return refs;
}
