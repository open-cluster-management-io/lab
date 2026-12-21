import { claimSourceEnabled, spokeOnlyLabel } from '../clusters/claims';
import { isClusterProfileOrigin, isOCMManagedProfile } from '../clusters/clusterProfile';
import { namespaceScopes } from '../common/namespaces';
import {
  decisionGenerators,
  isPlacementGenerator,
  pullApplication,
  pullApplicationSelector,
  selectsDecision,
} from './references';
import type { ResourceGraph } from './resourceGraph';
import {
  aboutGroup,
  apiGroup,
  appsGroup,
  ClusterConnection,
  clusterGroup,
  clusterLabel,
  clusterSetContains,
  hostingClusterClaim,
  inventoryGroup,
  isHosted,
  list,
  MapResource,
  operatorGroup,
  placementLabel,
  policyGroup,
  rootPolicyLabel,
  workGroup,
} from './resources';

/** Spoke connection name to the ManagedClusters verified as that connection. */
export type Registrations = Map<string, MapResource[]>;

/** Spoke connections verified as the ManagedCluster of this name on the hub. */
export function spokesRegisteredAs(registrations: Registrations, hub: string, name: string) {
  return [...registrations]
    .filter(([, clusters]) =>
      clusters.some(c => c.cluster === hub && c.object.metadata.name === name)
    )
    .map(([spoke]) => spoke);
}

function registrationAgents(graph: ResourceGraph, connection: string, member: string) {
  return graph
    .resourcesOfKind(connection, operatorGroup, 'Klusterlet')
    .filter(
      a =>
        !isHosted(a) &&
        !a.object.metadata.deletionTimestamp &&
        (!a.object.spec?.clusterName || a.object.spec.clusterName === member)
    );
}

function reportedSources(
  graph: ResourceGraph,
  connection: string,
  member: string,
  entries: MapResource[]
) {
  const agents = registrationAgents(graph, connection, member);
  const spec = agents.length === 1 ? agents[0].object.spec ?? {} : undefined;
  const sources = new Map<string, MapResource>();
  for (const entry of entries) {
    if (
      entry.object.metadata.labels?.[spokeOnlyLabel] !== undefined ||
      claimSourceEnabled(spec, entry.type.kind) === false
    )
      continue;
    const name = entry.object.metadata.name;
    // Without gate settings two conflicting IDs cannot identify this connection.
    if (!spec && sources.has(name)) {
      sources.delete(name);
      continue;
    }
    sources.set(name, entry);
  }
  return sources;
}

export function matchRegistration(graph: ResourceGraph, hub: string, c: ClusterConnection) {
  const { resourcesOfKind, findResource } = graph;
  const managed = resourcesOfKind(hub, clusterGroup, 'ManagedCluster');
  let cluster: MapResource;
  let profile: MapResource;
  if (c.origin) {
    if (!isClusterProfileOrigin(c.origin, hub)) return;
    const r = c.origin.resource;
    profile = findResource(hub, inventoryGroup, 'ClusterProfile', r.namespace, r.name);
    if (!profile || profile.object.metadata.uid !== r.uid) return;
    if (!isOCMManagedProfile(profile.object.metadata.labels)) return { profile };
    cluster = findResource(
      hub,
      clusterGroup,
      'ManagedCluster',
      '',
      profile.object.metadata.labels[clusterLabel]
    );
  } else if (c.selected) {
    const ids = [
      findResource(c.name, clusterGroup, 'ClusterClaim', '', 'id.k8s.io'),
      findResource(c.name, aboutGroup, 'ClusterProperty', '', 'id.k8s.io'),
    ].filter(id => id && id.object.metadata.labels?.[spokeOnlyLabel] === undefined);
    const matches = managed.filter(m => {
      const claim = reportedSources(graph, c.name, m.object.metadata.name, ids).get('id.k8s.io')
        ?.object.spec?.value;
      const reported = list(m.object.status?.clusterClaims).find(
        v => v.name === 'id.k8s.io'
      )?.value;
      if (claim && reported) return claim === reported;
      if (!claim && reported && ids.length > 1) return false;
      return (
        c.server && list(m.object.spec?.managedClusterClientConfigs).some(v => v.url === c.server)
      );
    });
    if (matches.length === 1) cluster = matches[0];
  }
  return { cluster, profile };
}

export function registerSpokes(
  graph: ResourceGraph,
  hub: string,
  connections: ClusterConnection[],
  registrations: Registrations
) {
  const { resourcesOfKind, includeResource, connect } = graph;
  for (const c of connections) {
    const { cluster, profile } = matchRegistration(graph, hub, c) ?? {};
    if (profile) {
      (includeResource(profile).connections ??= []).push({
        name: c.name,
        provider: c.origin.entryKey,
      });
    }
    if (!cluster || !c.selected) continue;
    const entry = registrations.get(c.name) ?? [];
    entry.push(cluster);
    registrations.set(c.name, entry);
    const claims = reportedSources(graph, c.name, cluster.object.metadata.name, [
      ...resourcesOfKind(c.name, clusterGroup, 'ClusterClaim'),
      ...resourcesOfKind(c.name, aboutGroup, 'ClusterProperty'),
    ]);
    for (const claim of claims.values()) {
      if (
        list(cluster.object.status?.clusterClaims).some(
          v => v.name === claim.object.metadata.name && v.value === claim.object.spec?.value
        )
      )
        connect(includeResource(cluster), includeResource(claim), 'Reports claim');
    }
    const agents = registrationAgents(graph, c.name, cluster.object.metadata.name);
    for (const agent of agents) {
      if (!agent.object.spec?.clusterName && agents.length !== 1) continue;
      connect(includeResource(cluster), includeResource(agent), 'Registration agent');
      if (profile) connect(includeResource(profile), includeResource(agent), 'Connects to spoke');
    }
  }
}
export function isBoundClusterSetBinding(binding: MapResource) {
  return list(binding.object.status?.conditions).some(
    condition => condition.type === 'Bound' && condition.status === 'True'
  );
}

export function connectPlacementInputs(graph: ResourceGraph, hub: string) {
  const { resourcesOfKind, includeResource, connect } = graph;
  const managed = resourcesOfKind(hub, clusterGroup, 'ManagedCluster');
  const profiles = resourcesOfKind(hub, inventoryGroup, 'ClusterProfile');
  for (const integration of resourcesOfKind(hub, appsGroup, 'GitOpsCluster')) {
    const ref = integration.object.spec?.placementRef;
    const name = integration.object.spec?.managedServiceAccountRef;
    if (!name || ref?.kind !== 'Placement' || apiGroup(ref.apiVersion) !== clusterGroup) continue;
    const ns = ref.namespace || integration.object.metadata.namespace;
    for (const decision of resourcesOfKind(hub, clusterGroup, 'PlacementDecision')) {
      if (
        decision.object.metadata.namespace !== ns ||
        decision.object.metadata.labels?.[placementLabel] !== ref.name
      )
        continue;
      for (const selected of list(decision.object.status?.decisions))
        if (selected.clusterName)
          graph.connectReference(includeResource(integration), hub, {
            group: 'authentication.open-cluster-management.io',
            kind: 'ManagedServiceAccount',
            name,
            namespace: selected.clusterName,
            relation: 'Uses cluster credential',
          });
    }
  }
  const members = new Map<string, Set<string>>();
  const profilesByMember = new Map<string, MapResource[]>();
  for (const profile of profiles) {
    const node = includeResource(profile);
    const { spec, status } = profile.object;
    if (spec?.displayName) node.facts.add('Display name · ' + spec.displayName);
    if (spec?.clusterManager?.name) node.facts.add('Cluster manager · ' + spec.clusterManager.name);
    if (status?.version?.kubernetes) node.facts.add('Kubernetes · ' + status.version.kubernetes);
    const memberId = profile.object.metadata.labels?.[inventoryGroup + '/inventory-member-id'];
    if (memberId) {
      node.facts.add('Inventory member ID · ' + memberId);
      if (!profilesByMember.has(memberId)) profilesByMember.set(memberId, []);
      profilesByMember.get(memberId).push(profile);
    }
    for (const p of [...list(status?.accessProviders), ...list(status?.credentialProviders)])
      node.facts.add('Access provider · ' + p.name);
  }
  for (const [memberId, peers] of profilesByMember) {
    if (peers.length < 2) continue;
    const id = JSON.stringify(['ocm-inventory-member', hub, memberId]);
    const member = {
      id,
      label: memberId,
      subtitle: 'Inventory member',
      connection: hub,
      facts: new Set<string>(),
    };
    graph.nodes.set(id, member);
    for (const profile of peers) connect(includeResource(profile), member, 'Identifies member');
  }
  for (const set of resourcesOfKind(hub, clusterGroup, 'ManagedClusterSet')) {
    const names = new Set<string>();
    members.set(set.object.metadata.name, names);
    for (const m of managed) {
      if (clusterSetContains(set.object, m.object)) {
        names.add(m.object.metadata.name);
        connect(includeResource(set), includeResource(m), 'Contains cluster');
      }
    }
  }
  const activeClusters = new Set(
    managed
      .filter(cluster => !cluster.object.metadata.deletionTimestamp)
      .map(cluster => cluster.object.metadata.name)
  );
  for (const binding of resourcesOfKind(hub, clusterGroup, 'ManagedClusterSetBinding')) {
    if (!isBoundClusterSetBinding(binding)) continue;
    const setMembers = members.get(binding.object.spec?.clusterSet);
    for (const profile of profiles) {
      const { namespace, labels } = profile.object.metadata;
      if (
        namespace === binding.object.metadata.namespace &&
        isOCMManagedProfile(labels) &&
        activeClusters.has(labels[clusterLabel]) &&
        setMembers?.has(labels[clusterLabel])
      )
        connect(includeResource(binding), includeResource(profile), 'Exposes profile');
    }
  }
  for (const p of resourcesOfKind(hub, clusterGroup, 'Placement')) {
    const sets = list<string>(p.object.spec?.clusterSets);
    const eligible = new Set<string>();
    for (const b of resourcesOfKind(hub, clusterGroup, 'ManagedClusterSetBinding')) {
      if (
        b.object.metadata.namespace === p.object.metadata.namespace &&
        isBoundClusterSetBinding(b) &&
        (!sets.length || sets.includes(b.object.spec?.clusterSet))
      ) {
        connect(includeResource(b), includeResource(p), 'Makes set available to');
        members.get(b.object.spec?.clusterSet)?.forEach(name => eligible.add(name));
      }
    }
    for (const config of list(p.object.spec?.prioritizerPolicy?.configurations)) {
      const score = config.scoreCoordinate?.addOn;
      if (!score) continue;
      for (const s of resourcesOfKind(hub, clusterGroup, 'AddOnPlacementScore').filter(
        s =>
          s.object.metadata.name === score.resourceName && eligible.has(s.object.metadata.namespace)
      ))
        connect(includeResource(p), includeResource(s), 'Score input · ' + score.scoreName);
    }
  }
}
export function connectArgoApplications(graph: ResourceGraph, hub: string) {
  const {
    resourcesOfKind,
    findResource,
    requestCollection,
    includeResource,
    connect,
    findType,
    connectionsByName,
  } = graph;
  if (!resourcesOfKind(hub, clusterGroup, 'ManagedCluster').length) return;
  // These resources can refer to OCM from outside its API groups.
  for (const kind of ['ApplicationSet', 'Application']) {
    const type = findType(hub, 'argoproj.io', kind);
    if (!type) continue;
    const namespaces = connectionsByName.get(hub)?.namespaces ?? [];
    for (const namespace of namespaceScopes(namespaces))
      requestCollection({
        cluster: hub,
        type,
        namespace,
        labelSelector: kind === 'Application' ? pullApplicationSelector : undefined,
      });
  }
  for (const app of resourcesOfKind(hub, 'argoproj.io', 'Application')) {
    if (pullApplication(app.object.metadata.labels)) includeResource(app);
  }
  for (const app of resourcesOfKind(hub, 'argoproj.io', 'ApplicationSet')) {
    for (const generator of decisionGenerators(app.object.spec?.generators)) {
      const name = generator.configMapRef;
      if (!name) continue;
      const ns = app.object.metadata.namespace;
      const type = findType(hub, '', 'ConfigMap');
      if (!type) continue;
      requestCollection({ cluster: hub, type, namespace: ns, name });
      const cm = findResource(hub, '', 'ConfigMap', ns, name);
      if (!isPlacementGenerator(cm?.object.data)) continue;
      includeResource(app);
      for (const decision of resourcesOfKind(hub, clusterGroup, 'PlacementDecision')) {
        if (
          decision.object.metadata.namespace === ns &&
          selectsDecision(generator, decision.object)
        )
          connect(includeResource(app), includeResource(decision), 'Reads placement decision');
      }
    }
  }
}
export function connectSpokeResources(graph: ResourceGraph, registrations: Registrations) {
  const {
    resourcesOfKind,
    findResource,
    includeResource,
    connect,
    connectReference,
    connectionsByName,
  } = graph;
  for (const [spoke, entries] of registrations) {
    for (const copy of resourcesOfKind(spoke, policyGroup, 'Policy')) {
      const root = copy.object.metadata.labels?.[rootPolicyLabel];
      if (!root) continue;
      const originals = entries.flatMap(cluster => {
        const original = findResource(
          cluster.cluster,
          policyGroup,
          'Policy',
          cluster.object.metadata.name,
          copy.object.metadata.name
        );
        if (
          !original ||
          original === copy ||
          original.object.metadata.labels?.[rootPolicyLabel] !== root
        )
          return [];
        const fenced = original.object.metadata.annotations?.[policyGroup + '/managed-cluster-uid'];
        return !fenced || fenced === cluster.object.metadata.uid ? [original] : [];
      });
      if (originals.length === 1)
        connect(includeResource(originals[0]), includeResource(copy), 'Synchronizes policy');
    }
    for (const target of entries) {
      const hub = target.cluster;
      const managedName = target.object.metadata.name;
      for (const report of resourcesOfKind(hub, appsGroup, 'SubscriptionReport')) {
        if (
          report.object.reportType !== 'Application' ||
          !list(report.object.results).some(result => result.source === managedName)
        )
          continue;
        for (const resource of list(report.object.resources)) {
          if (resource.kind && resource.name && resource.apiVersion)
            connectReference(includeResource(report), spoke, {
              group: apiGroup(resource.apiVersion),
              kind: resource.kind,
              name: resource.name,
              namespace: resource.namespace,
              uid: resource.uid,
              relation: 'Live object at reported address',
            });
        }
      }
      for (const permission of resourcesOfKind(
        hub,
        'rbac.open-cluster-management.io',
        'ClusterPermission'
      )) {
        if (permission.object.metadata.namespace !== managedName) continue;
        const status = permission.object.status?.resourceStatus;
        for (const [field, kind] of [
          ['roles', 'Role'],
          ['roleBindings', 'RoleBinding'],
          ['clusterRoles', 'ClusterRole'],
          ['clusterRoleBindings', 'ClusterRoleBinding'],
        ]) {
          for (const resource of list(status?.[field])) {
            if (resource.name)
              connectReference(includeResource(permission), spoke, {
                group: 'rbac.authorization.k8s.io',
                kind,
                name: resource.name,
                namespace: resource.namespace,
                relation: 'Reports RBAC on spoke',
              });
          }
        }
      }
      for (const report of resourcesOfKind(hub, appsGroup, 'SubscriptionStatus')) {
        if (report.object.metadata.labels?.[appsGroup + '/cluster'] !== managedName) continue;
        for (const resource of list(report.object.statuses?.packages)) {
          if (resource.kind && resource.name && resource.apiVersion)
            connectReference(includeResource(report), spoke, {
              group: apiGroup(resource.apiVersion),
              kind: resource.kind,
              name: resource.name,
              namespace: resource.namespace,
              relation: 'Reports package on spoke',
            });
        }
      }
      const hosting = hostingClusterClaim(target.object.status?.clusterClaims);
      for (const host of hosting ? spokesRegisteredAs(registrations, hub, hosting) : []) {
        for (const agent of resourcesOfKind(host, operatorGroup, 'Klusterlet')) {
          if (isHosted(agent) && agent.object.spec?.clusterName === target.object.metadata.name)
            connect(includeResource(target), includeResource(agent), 'Hosted registration agent');
        }
      }
    }
    for (const applied of resourcesOfKind(spoke, workGroup, 'AppliedManifestWork')) {
      const spec = applied.object.spec ?? {};
      const matching = entries.filter(
        cluster => spec.hubHash && connectionsByName.get(cluster.cluster)?.hubHash === spec.hubHash
      );
      if (matching.length !== 1) {
        includeResource(applied).facts.add(
          'Originating hub could not be verified from spec.hubHash'
        );
        continue;
      }
      const [cluster] = matching;
      connectReference(includeResource(applied), cluster.cluster, {
        group: workGroup,
        kind: 'ManifestWork',
        name: spec.manifestWorkName,
        namespace: cluster.object.metadata.name,
        relation: 'Applied on spoke',
        incoming: true,
      });
    }
  }
}
