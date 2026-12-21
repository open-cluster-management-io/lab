import { isOCMManagedProfile } from '../clusters/clusterProfile';
import { appliedIdentity } from '../managed/workloads';
import { currentManifest, manifestSeverity, reportedConditions } from '../manifestwork/status';
import { indexDependents } from './dependents';
import type { ResourceCatalog } from './discovery';
import {
  connectArgoApplications,
  connectPlacementInputs,
  connectSpokeResources,
  registerSpokes,
  Registrations,
  spokesRegisteredAs,
} from './fleetRelations';
import { localReferences } from './references';
import { createResourceGraph, MapNode, ObservedCollection, ResourceGraph } from './resourceGraph';
import {
  addonGroup,
  apiGroup,
  ClusterConnection,
  clusterLabel,
  inventoryGroup,
  isHosted,
  isType,
  list,
  MapResource,
  ObjectRef,
  policyGroup,
  refFromObject,
  workGroup,
} from './resources';
export type { MapNode, ObservedCollection, Topology } from './resourceGraph';

export function connectAppliedResources(graph: ResourceGraph, source: MapNode) {
  const { cluster, object } = source.item;
  for (const ref of list<ObjectRef>(object.status?.appliedResources)) {
    const target = graph.resolveReference(source, cluster, {
      ...ref,
      relation: 'Applied resource',
    });
    if (!target?.item) continue;
    const identity = appliedIdentity(ref.uid, target.item.object.metadata, object.metadata.uid);
    graph.connect(
      source,
      target,
      identity === 'verified' ? 'Applied resource' : 'Address match only'
    );
  }
}

function connectProfileCredential(graph: ResourceGraph, item: MapResource, node: MapNode) {
  const { cluster, object } = item;
  const { findResource, connect, includeResource } = graph;
  const from = object.metadata.labels?.['authentication.open-cluster-management.io/synced-from'];
  if (from) {
    for (const owner of object.metadata.ownerReferences || []) {
      if (owner.kind !== 'ClusterProfile' || apiGroup(owner.apiVersion) !== inventoryGroup)
        continue;
      const profile = findResource(
        cluster,
        inventoryGroup,
        'ClusterProfile',
        object.metadata.namespace,
        owner.name
      );
      if (
        !profile ||
        owner.uid !== profile.object.metadata.uid ||
        !isOCMManagedProfile(profile.object.metadata.labels)
      )
        continue;
      // synced-from is "<namespace>-<account name>", and the profile label gives the namespace.
      const ns = profile.object.metadata.labels[clusterLabel];
      if (!from.startsWith(ns + '-')) continue;
      const account = findResource(
        cluster,
        'authentication.open-cluster-management.io',
        'ManagedServiceAccount',
        ns,
        from.slice(ns.length + 1)
      );
      if (account) connect(includeResource(account), node, 'Supplies profile credential');
    }
  }
}
export function addWorkManifests(
  graph: ResourceGraph,
  item: MapResource,
  node: MapNode,
  targets: string[],
  expanded: boolean
) {
  const { object } = item;
  const { nodes, connect, connectReference } = graph;
  const ns = object.metadata.namespace;
  if (!targets.length)
    node.facts.add('Spoke connection not selected or its identity could not be verified');
  const executor = object.spec?.executor?.subject;
  if (executor?.type === 'ServiceAccount' && executor.serviceAccount?.name) {
    for (const spoke of targets)
      connectReference(node, spoke, {
        group: '',
        kind: 'ServiceAccount',
        name: executor.serviceAccount.name,
        namespace: executor.serviceAccount.namespace,
        relation: 'Executes work as',
      });
  }
  const reported = list(object.status?.resourceStatus?.manifests);
  for (const [index, manifest] of list(object.spec?.workload?.manifests).entries()) {
    const ref = refFromObject(manifest);
    const observation = reported.find(
      report =>
        currentManifest(object.metadata.generation, report.conditions) &&
        report.resourceMeta?.ordinal === index &&
        report.resourceMeta?.name === ref.name &&
        report.resourceMeta?.kind === ref.kind &&
        (report.resourceMeta?.group || '') === ref.group &&
        (!ref.namespace || report.resourceMeta?.namespace === ref.namespace)
    );
    const conditions = reportedConditions(object.metadata.generation, observation?.conditions);
    const summary = conditions.map(c => c.type + '=' + c.status).join(', ');
    const title =
      (ref.kind || 'Manifest') + ' ' + [ref.namespace, ref.name].filter(Boolean).join('/');
    node.facts.add('Declares ' + title + ' · ' + (summary || 'no applied status reported'));
    if (expanded) {
      const id = JSON.stringify(['ocm-manifest', node.id, index]);
      const declared: MapNode = {
        id,
        label: ref.name || '#' + (index + 1),
        subtitle: 'Declared ' + (ref.kind || 'manifest'),
        status: manifestSeverity(conditions),
        facts: new Set([title, 'Target cluster · ' + ns, summary || 'No applied status reported']),
      };
      for (const c of conditions)
        if (c.reason || c.message)
          declared.facts.add([c.type, c.reason, c.message].filter(Boolean).join(' · '));
      let live = false;
      for (const spoke of targets) {
        if (!ref.name) continue;
        const target = graph.resolveReference(declared, spoke, {
          ...ref,
          namespace: observation?.resourceMeta?.namespace || ref.namespace,
          relation: 'Live object at declared address',
        });
        if (target) {
          connect(node, target, 'Live object at declared address');
          live = true;
        }
      }
      if (!live) {
        declared.facts.add(
          targets.length
            ? 'Live resource unverified'
            : 'Spoke connection not selected or its identity could not be verified'
        );
        nodes.set(id, declared);
        connect(node, declared, 'Declares');
      }
    }
  }
}
function addTemplateObjects(graph: ResourceGraph, item: MapResource, parent: MapNode) {
  let templates: Record<string, any>[];
  if (isType(item, workGroup, 'ManifestWorkReplicaSet'))
    templates = list(item.object.spec?.manifestWorkTemplate?.workload?.manifests);
  else if (isType(item, addonGroup, 'AddOnTemplate'))
    templates = list(item.object.spec?.agentSpec?.workload?.manifests);
  else if (isType(item, policyGroup, 'Policy'))
    templates = list(item.object.spec?.['policy-templates'])
      .map(t => t.objectDefinition)
      .filter(Boolean);
  else return;
  for (const [index, template] of templates.entries()) {
    const ref = refFromObject(template);
    const node: MapNode = {
      id: JSON.stringify(['ocm-template', parent.id, index]),
      label: ref.name || '#' + (index + 1),
      subtitle: 'Template ' + (ref.kind || 'object'),
      facts: new Set([template.apiVersion, ref.namespace].filter(Boolean)),
    };
    graph.nodes.set(node.id, node);
    graph.connect(parent, node, 'Defines template');
  }
}
export function buildTopology(
  catalogs: Map<string, ResourceCatalog>,
  collections: Map<string, ObservedCollection>,
  connections: ClusterConnection[],
  expanded: boolean
) {
  const graph = createResourceGraph(
    catalogs,
    collections,
    connections,
    expanded ? 'related' : 'fleet'
  );
  const { includeResource, connectReference, queue, nodes, edges, requests } = graph;
  const dependents = indexDependents(expanded ? collections.values() : []);
  const registrations: Registrations = new Map();
  for (const hub of catalogs.keys()) {
    registerSpokes(graph, hub, connections, registrations);
    connectPlacementInputs(graph, hub);
    if (expanded) connectArgoApplications(graph, hub);
  }
  connectSpokeResources(graph, registrations);
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i];
    const node = includeResource(item);
    const { cluster, object } = item;

    if (isType(item, inventoryGroup, 'PlacementDecision')) {
      if (object.schedulerName) node.facts.add('Scheduler · ' + object.schedulerName);
      for (const decision of list(object.decisions)) {
        const profile = decision.clusterProfileRef;
        if (profile?.name && decision.reason)
          node.facts.add(
            [profile.namespace || object.metadata.namespace, profile.name].join('/') +
              ' · ' +
              decision.reason
          );
      }
    }
    if (isType(item, '', 'Secret')) connectProfileCredential(graph, item, node);
    for (const ref of localReferences(item)) {
      if (isHosted(item) && ref.relation === 'Reports related resource') {
        // Hosted operator status mixes management- and managed-cluster addresses without a cluster field.
        // Ownership on the actual API server supplies edges independently.
        node.facts.add(
          'Reported by hosted operator · ' +
            [ref.resource, ref.namespace, ref.name].filter(Boolean).join('/') +
            ' · cluster unspecified'
        );
      } else connectReference(node, cluster, ref);
    }
    if (isType(item, workGroup, 'AppliedManifestWork')) connectAppliedResources(graph, node);

    if (isType(item, workGroup, 'ManifestWork')) {
      const spokes = spokesRegisteredAs(registrations, cluster, object.metadata.namespace);
      addWorkManifests(graph, item, node, spokes, expanded);
    }
    if (expanded) {
      addTemplateObjects(graph, item, node);
      if (
        node.hasCustomResourceRoute &&
        graph.findType(cluster, 'apiextensions.k8s.io', 'CustomResourceDefinition')
      )
        connectReference(node, cluster, {
          group: 'apiextensions.k8s.io',
          kind: 'CustomResourceDefinition',
          name: item.type.resource + '.' + item.type.group,
          relation: 'Defined by',
        });
      if (object.metadata.namespace && graph.findType(cluster, '', 'Namespace'))
        connectReference(node, cluster, {
          group: '',
          kind: 'Namespace',
          name: object.metadata.namespace,
          relation: 'In namespace',
        });
      for (const { ref, relation } of dependents(item))
        connectReference(node, cluster, { ...ref, relation }, child =>
          localReferences(child).some(
            parent =>
              parent.incoming &&
              parent.relation === relation &&
              parent.group === item.type.group &&
              parent.kind === item.type.kind &&
              parent.name === object.metadata.name &&
              (!item.type.namespaced || parent.namespace === object.metadata.namespace) &&
              (!parent.uid || parent.uid === object.metadata.uid)
          )
        );
    }
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()], requests };
}
