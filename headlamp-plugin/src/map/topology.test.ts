import { describe, expect, it, vi } from 'vitest';
import { managerLabel } from '../clusters/clusterProfile';
import { collectionKey } from './discovery';
import { buildFleetOverview, distributionPath, FleetFocus } from './overview';
import {
  aboutGroup,
  addonGroup,
  appsGroup,
  ClusterConnection,
  clusterGroup,
  clusterLabel,
  fleetGroup,
  inventoryGroup,
  operatorGroup,
  ResourceType,
  statusOf,
  workGroup,
} from './resources';
import { buildTopology, ObservedCollection } from './topology';

vi.mock('@kinvolk/headlamp-plugin/lib', () => ({
  ApiProxy: {},
  K8s: {
    ResourceClasses: {},
    labelSelectorToQuery: (s: { matchLabels: { app: string } }) => 'app=' + s.matchLabels.app,
  },
}));

/** Origin of a connection discovered from a Cluster API Cluster rather than a ClusterProfile. */
const capiOrigin = (): ClusterConnection['origin'] => ({
  cluster: 'hub',
  entryKey: 'kubeconfig',
  resource: {
    apiVersion: 'cluster.x-k8s.io/v1beta2',
    plural: 'clusters',
    namespace: 'team',
    name: 'edge',
    uid: 'capi-uid',
  },
});

function fixture() {
  const connections: ClusterConnection[] = ['hub', 'east', 'west'].map(name => ({
    name,
    selected: true,
    namespaces: [],
    server: 'https://' + name,
    hubHash: 'hash-' + name,
  }));
  const catalogs = new Map(
    connections.map(c => [c.name, { types: [] as ResourceType[], errors: [] }])
  );
  const collections = new Map<string, ObservedCollection>();
  function add(
    cluster: string,
    group: string,
    kind: string,
    name: string,
    namespace: string,
    fields: Record<string, any> = {},
    metadataOnly = false
  ) {
    const type = {
      apiVersion: group ? group + '/v1' : 'v1',
      group,
      kind,
      resource: kind.toLowerCase() + 's',
      namespaced: !!namespace,
    };
    catalogs.get(cluster).types.push(type);
    const object = {
      ...fields,
      metadata: {
        name,
        namespace,
        uid: [cluster, group, kind, namespace, name].join(':'),
        ...fields.metadata,
      },
    };
    const request = { type, cluster, metadataOnly };
    const key = collectionKey(request);
    if (!collections.has(key)) collections.set(key, { request, items: [], loaded: true });
    collections.get(key).items.push(object);
    return object.metadata.uid as string;
  }
  return {
    add,
    connections,
    collections,
    catalogs,
    graph: (expanded = true) => buildTopology(catalogs, collections, connections, expanded),
  };
}

function resolveFocusedRequests(f: ReturnType<typeof fixture>, selection: FleetFocus) {
  const graph = () => buildFleetOverview(f.catalogs, f.collections, f.connections, selection);
  const initialCollections = [...f.collections.values()];
  for (let round = 0; round < 4; round++) {
    for (const [key, request] of graph().requests) {
      if (f.collections.has(key)) continue;
      const initial = initialCollections.find(
        collection =>
          collection.request.cluster === request.cluster &&
          collection.request.type.group === request.type.group &&
          collection.request.type.kind === request.type.kind
      );
      f.collections.set(key, {
        request,
        items: (initial?.items ?? []).filter(
          object =>
            (!request.namespace || request.namespace === object.metadata.namespace) &&
            (!request.name || request.name === object.metadata.name)
        ),
        loaded: true,
      });
    }
  }
  return graph();
}

describe('OCM topology', () => {
  it('explains an unselected trace hub without querying another hub for its resources', () => {
    const f = fixture();
    f.add('hub', clusterGroup, 'ManagedCluster', 'east', '');
    const graph = buildFleetOverview(f.catalogs, f.collections, f.connections, {
      hub: 'other-hub',
      work: 'previous-work',
    });
    expect(graph.nodes).toContainEqual(
      expect.objectContaining({ label: 'Distribution path unavailable', connection: 'other-hub' })
    );
    expect(graph.requests.size).toBe(0);
  });

  it('shows which bound ClusterSet exposes an OCM ClusterProfile in the focused distribution', () => {
    const f = fixture();
    const east = f.add('hub', clusterGroup, 'ManagedCluster', 'east', '', {
      metadata: { labels: { [clusterGroup + '/clusterset']: 'default', team: 'east' } },
    });
    const global = f.add('hub', clusterGroup, 'ManagedClusterSet', 'global', '', {
      spec: { clusterSelector: { selectorType: 'LabelSelector', labelSelector: {} } },
    });
    f.add('hub', clusterGroup, 'ManagedClusterSet', 'other', '', {
      spec: {
        clusterSelector: {
          selectorType: 'LabelSelector',
          labelSelector: { matchLabels: { team: 'west' } },
        },
      },
    });
    f.add('hub', clusterGroup, 'ManagedClusterSet', 'default', '');
    const addBinding = (namespace: string, clusterSet: string, status: 'True' | 'False') =>
      f.add('hub', clusterGroup, 'ManagedClusterSetBinding', clusterSet, namespace, {
        spec: { clusterSet },
        status: { conditions: [{ type: 'Bound', status }] },
      });
    const binding = addBinding('fleet', 'global', 'True');
    const wrongNamespace = addBinding('elsewhere', 'global', 'True');
    const wrongSelector = addBinding('fleet', 'other', 'True');
    const unbound = addBinding('fleet', 'default', 'False');
    const profile = f.add('hub', inventoryGroup, 'ClusterProfile', 'east', 'fleet', {
      metadata: { labels: { [clusterLabel]: 'east', [managerLabel]: 'open-cluster-management' } },
    });
    const unmanaged = f.add('hub', inventoryGroup, 'ClusterProfile', 'third-party', 'fleet', {
      metadata: { labels: { [clusterLabel]: 'east', [managerLabel]: 'other-manager' } },
    });

    const focus = () =>
      buildFleetOverview(f.catalogs, f.collections, f.connections, { hub: 'hub', cluster: east });
    const initial = focus();
    expect([...initial.requests.values()]).toContainEqual(
      expect.objectContaining({
        labelSelector: managerLabel + '=open-cluster-management,' + clusterLabel + '=east',
        type: expect.objectContaining({ kind: 'ClusterProfile' }),
      })
    );
    const focused = resolveFocusedRequests(f, { hub: 'hub', cluster: east });
    expect(focused.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: global, target: binding, label: 'Bound into namespace' }),
        expect.objectContaining({ source: binding, target: profile, label: 'Exposes profile' }),
        expect.objectContaining({ source: east, target: profile, label: 'Publishes profile' }),
      ])
    );
    for (const edgeSource of [wrongNamespace, wrongSelector, unbound])
      expect(focused.nodes.find(n => n.id === edgeSource)).toBeUndefined();
    expect(focused.nodes.some(n => n.id === unmanaged)).toBe(false);
    expect(f.graph(false).edges.filter(e => e.label === 'Exposes profile')).toEqual([
      expect.objectContaining({ source: binding, target: profile }),
    ]);
  });

  it('shows default, desired, and applied add-on templates for the selected cluster', () => {
    const f = fixture();
    const east = f.add('hub', clusterGroup, 'ManagedCluster', 'east', '');
    f.add('hub', clusterGroup, 'ManagedCluster', 'west', '');
    const type = { group: addonGroup, resource: 'addontemplates' };
    const defaults = f.add('hub', addonGroup, 'AddOnTemplate', 'default-template', '');
    const desired = f.add('hub', addonGroup, 'AddOnTemplate', 'next-template', '');
    const applied = f.add('hub', addonGroup, 'AddOnTemplate', 'current-template', '');
    const unused = f.add('hub', addonGroup, 'AddOnTemplate', 'unused-template', '');
    const definition = f.add('hub', addonGroup, 'ClusterManagementAddOn', 'agent', '', {
      spec: { defaultConfigs: [{ ...type, name: 'default-template' }] },
      status: {
        defaultConfigReferences: [
          {
            ...type,
            desiredConfig: { name: 'default-template' },
            lastAppliedConfig: { name: 'default-template' },
          },
        ],
      },
    });
    const addon = f.add('hub', addonGroup, 'ManagedClusterAddOn', 'agent', 'east', {
      status: {
        configReferences: [
          {
            ...type,
            desiredConfig: { name: 'next-template' },
            lastAppliedConfig: { name: 'current-template' },
          },
        ],
      },
    });
    const westAddon = f.add('hub', addonGroup, 'ManagedClusterAddOn', 'agent', 'west', {
      spec: { configs: [{ ...type, name: 'unused-template' }] },
    });

    const distribution = resolveFocusedRequests(f, { hub: 'hub', cluster: east });
    expect(distribution.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: east, target: addon, label: 'Has add-on' }),
        expect.objectContaining({ source: definition, target: addon, label: 'Installed as' }),
        expect.objectContaining({
          source: definition,
          target: defaults,
          label: 'Default configuration',
        }),
        expect.objectContaining({ source: addon, target: desired, label: 'Desired configuration' }),
        expect.objectContaining({ source: addon, target: applied, label: 'Applied configuration' }),
      ])
    );
    expect(distribution.nodes.some(node => [westAddon, unused].includes(node.id))).toBe(false);
    expect(
      [...distribution.requests.values()]
        .filter(r => r.type.kind === 'ManagedClusterAddOn')
        .map(r => r.namespace)
    ).toEqual(['east']);
    expect(
      [...distribution.requests.values()]
        .filter(r => r.type.kind === 'AddOnTemplate')
        .map(r => r.name)
        .sort()
    ).toEqual(['current-template', 'default-template', 'next-template']);
  });

  it('keeps the WorkReplicaSet and its Placement visible when tracing a generated work', () => {
    const f = fixture();
    const east = f.add('hub', clusterGroup, 'ManagedCluster', 'east', '');
    const placement = f.add('hub', clusterGroup, 'Placement', 'select-east', 'fleet');
    const owner = f.add('hub', workGroup, 'ManifestWorkReplicaSet', 'parent-work', 'fleet', {
      spec: { placementRefs: [{ name: 'select-east' }] },
    });
    const work = f.add('hub', workGroup, 'ManifestWork', 'generated-work', 'east', {
      metadata: {
        annotations: {
          'work.open-cluster-management.io/manifestworkreplicaset-owner': 'fleet/parent-work',
        },
      },
    });
    const distribution = resolveFocusedRequests(f, { hub: 'hub', cluster: east, work });
    expect(distribution.edges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: owner, target: work, label: 'Creates work' }),
        expect.objectContaining({ source: owner, target: placement, label: 'Uses placement' }),
      ])
    );
  });

  it('opens only the selected cluster distribution and retrieves its placements by reference', () => {
    const f = fixture();
    const east = f.add('hub', clusterGroup, 'ManagedCluster', 'east', '');
    f.add('hub', clusterGroup, 'ManagedCluster', 'west', '');
    const eastWork = f.add('hub', workGroup, 'ManifestWork', 'rollout', 'east', {
      status: { conditions: [{ type: 'Applied', status: 'False' }] },
    });
    const westWork = f.add('hub', workGroup, 'ManifestWork', 'rollout', 'west');
    const decision = f.add('hub', clusterGroup, 'PlacementDecision', 'east-selection', 'team', {
      metadata: { labels: { [clusterGroup + '/placement']: 'rollout' } },
      status: { decisions: [{ clusterName: 'east' }] },
    });
    f.add('hub', clusterGroup, 'PlacementDecision', 'west-selection', 'team', {
      status: { decisions: [{ clusterName: 'west' }] },
    });
    const placement = f.add('hub', clusterGroup, 'Placement', 'rollout', 'team');
    const overview = buildFleetOverview(f.catalogs, f.collections, f.connections, {});
    expect(overview.nodes).toHaveLength(3);
    expect(overview.nodes.find(n => n.id === east).workSummary).toEqual({ total: 1, failed: 1 });
    expect([...overview.requests.values()].map(r => r.type.kind).sort()).toEqual([
      'ManagedCluster',
      'ManifestWork',
    ]);
    const focused = () =>
      buildFleetOverview(f.catalogs, f.collections, f.connections, { hub: 'hub', cluster: east });
    // Respond to scoped requests as the API would: list a namespace or resolve one name.
    for (const [key, request] of focused().requests) {
      if (f.collections.has(key)) continue;
      const broad = [...f.collections.values()].find(
        c => c.request.type.kind === request.type.kind
      );
      const items = broad.items.filter(
        o =>
          (!request.name || request.name === o.metadata.name) &&
          (!request.namespace || request.namespace === o.metadata.namespace)
      );
      f.collections.set(key, { request, items, loaded: true });
    }
    const distribution = focused();
    const ids = distribution.nodes.map(n => n.id);
    expect(ids).toEqual(expect.arrayContaining([east, eastWork, decision, placement]));
    expect(ids).not.toContain(westWork);
    expect(distribution.nodes.some(n => n.label === 'west-selection')).toBe(false);
    expect(
      [...distribution.requests.values()]
        .filter(r => r.type.kind === 'ManifestWork')
        .map(r => r.namespace)
    ).toEqual(['east']);
    const works = [...f.collections.values()].find(c => c.request.namespace === 'east');
    works.items = [];
    works.error = '403 Forbidden';
    works.loaded = false;
    expect(focused().nodes.find(n => n.id === east).workSummary.total).toBeUndefined();
    expect(focused().nodes.some(n => n.id === eastWork)).toBe(false);
  });
  it('shows namespaced work even if listing ManagedClusters is forbidden, and distinguishes an empty namespace from denied access', () => {
    const f = fixture();
    f.add('hub', clusterGroup, 'ManagedCluster', 'east', '');
    const work = f.add('hub', workGroup, 'ManifestWork', 'web', 'east');
    const members = [...f.collections.values()].find(c => c.request.type.kind === 'ManagedCluster');
    members.items = [];
    members.error = '403 Forbidden';
    const broad = [...f.collections.values()].find(c => c.request.type.kind === 'ManifestWork');
    f.connections[0].namespaces = ['east', 'empty', 'denied'];
    for (const ns of f.connections[0].namespaces) {
      const request = { ...broad.request, namespace: ns };
      f.collections.set(collectionKey(request), {
        request,
        items: ns === 'east' ? broad.items : [],
        loaded: ns !== 'denied',
        error: ns === 'denied' ? '403 Forbidden' : undefined,
      });
    }
    const graph = buildFleetOverview(f.catalogs, f.collections, f.connections, {});
    expect(graph.nodes.find(n => n.id === work)?.facts).toContain('ManagedCluster · 403 Forbidden');
    expect(graph.nodes.find(n => n.subtitle === 'OCM hub')?.status).toBe('warning');
    expect(graph.edges.some(e => e.target === work)).toBe(true);
    expect(graph.nodes.find(n => n.scope?.namespace === 'empty')?.label).toBe('No ManifestWorks');
    expect(graph.nodes.find(n => n.scope?.namespace === 'denied')?.status).toBe('warning');
    expect(
      [...graph.requests.values()]
        .filter(r => r.type.kind === 'ManifestWork')
        .map(r => r.namespace)
        .sort()
    ).toEqual(['denied', 'east', 'empty']);

    // Keep a direct Work focus when the user clears the global namespace filter.
    f.connections[0].namespaces = [];
    const direct = buildFleetOverview(f.catalogs, f.collections, f.connections, {
      hub: 'hub',
      work,
    });
    expect(direct.nodes.find(n => n.id === work)?.facts).toContain(
      'ManagedCluster · 403 Forbidden'
    );
  });

  it('follows a CronJob through its own Jobs to Pods without assuming a CronJob selector', () => {
    const f = fixture();
    const cluster = f.add('hub', clusterGroup, 'ManagedCluster', 'east', '', {
      spec: { managedClusterClientConfigs: [{ url: 'https://east' }] },
    });
    const work = f.add('hub', workGroup, 'ManifestWork', 'backup', 'east', {
      spec: {
        workload: {
          manifests: [
            {
              apiVersion: 'batch/v1',
              kind: 'CronJob',
              metadata: { name: 'backup', namespace: 'apps' },
            },
          ],
        },
      },
    });
    const cron = f.add('east', 'batch', 'CronJob', 'backup', 'apps');
    const owner = { kind: 'CronJob', apiVersion: 'batch/v1', uid: cron, name: 'backup' };
    const job = f.add('east', 'batch', 'Job', 'run', 'apps', {
      metadata: { ownerReferences: [owner] },
      spec: { selector: { matchLabels: { app: 'web' } } },
    });
    const other = f.add('east', 'batch', 'Job', 'previous', 'apps', {
      metadata: { ownerReferences: [{ ...owner, uid: 'former-cronjob' }] },
    });
    const pod = f.add('east', '', 'Pod', 'run-1', 'apps', {
      metadata: { ownerReferences: [{ ...owner, kind: 'Job', name: 'run', uid: job }] },
    });
    const result = resolveFocusedRequests(f, { hub: 'hub', cluster, work, children: [cron, job] });
    expect(result.nodes.map(n => n.id)).toContain(pod);
    expect(result.nodes.map(n => n.id)).not.toContain(other);
    expect([...result.requests.values()].find(r => r.type.kind === 'Job')).toMatchObject({
      namespace: 'apps',
    });
  });

  it('uses the verified live target once, narrows child watches by selector and keeps the owner UID authoritative', () => {
    const f = fixture();
    const cluster = f.add('hub', clusterGroup, 'ManagedCluster', 'east', '', {
      spec: { managedClusterClientConfigs: [{ url: 'https://east' }] },
    });
    const metadata = { name: 'web', namespace: 'apps' };
    const work = f.add('hub', workGroup, 'ManifestWork', 'install', 'east', {
      spec: { workload: { manifests: [{ kind: 'Deployment', apiVersion: 'apps/v1', metadata }] } },
    });
    const selector = { matchLabels: { app: 'web' } };
    const dep = f.add('east', 'apps', 'Deployment', 'web', 'apps', { spec: { selector } });
    const owner = { apiVersion: 'apps/v1', kind: 'Deployment', uid: dep, name: 'web' };
    const rs = f.add('east', 'apps', 'ReplicaSet', 'web-1', 'apps', {
      spec: { selector },
      metadata: { ownerReferences: [owner] },
    });
    const unrelated = f.add('east', 'apps', 'ReplicaSet', 'web-2', 'apps', {
      metadata: { ownerReferences: [{ ...owner, uid: 'old-deployment' }] },
    });
    const pod = f.add('east', '', 'Pod', 'web-pod', 'apps', {
      metadata: { ownerReferences: [{ ...owner, kind: 'ReplicaSet', uid: rs, name: 'web-1' }] },
    });
    const focus = { hub: 'hub', cluster, work, children: [dep, rs] };
    const graph = () => buildFleetOverview(f.catalogs, f.collections, f.connections, focus);
    // Satisfy requests from each incremental expansion.
    for (let n = 0; n < 5; n++) {
      for (const [key, request] of graph().requests) {
        if (f.collections.has(key)) continue;
        const broad = [...f.collections.values()].find(
          c =>
            c.request.type === request.type ||
            (c.request.cluster === request.cluster && c.request.type.kind === request.type.kind)
        );
        const items = broad.items.filter(
          o =>
            (!request.namespace || o.metadata.namespace === request.namespace) &&
            (!request.name || o.metadata.name === request.name)
        );
        f.collections.set(key, { request, items, loaded: true });
      }
    }
    const result = graph();
    expect(result.nodes.filter(n => n.id === dep)).toHaveLength(1);
    expect(result.nodes.some(n => n.subtitle === 'Declared Deployment')).toBe(false);
    expect(result.edges).toContainEqual(expect.objectContaining({ source: work, target: dep }));
    expect(result.nodes.map(n => n.id)).toContain(pod);
    expect(result.nodes.map(n => n.id)).not.toContain(unrelated);
    expect(
      [...result.requests.values()]
        .filter(r => ['ReplicaSet', 'Pod'].includes(r.type.kind))
        .map(r => [r.namespace, r.labelSelector])
    ).toEqual([
      ['apps', 'app=web'],
      ['apps', 'app=web'],
    ]);
    const named = [...f.collections.values()].find(c => c.request.name === 'web');
    named.error = '403 Forbidden';
    named.loaded = false;
    named.items = [];
    const denied = graph();
    expect(
      [...denied.nodes.find(n => n.subtitle === 'Declared Deployment').facts].join(' ')
    ).toContain('403 Forbidden');
    expect(denied.nodes.some(n => n.id === dep)).toBe(false);
  });

  it('leaves completed Pod health to Headlamp and recognizes unsatisfied placements and unsuccessful rollouts', () => {
    function health(group: string, kind: string, type: string, reason?: string) {
      return statusOf({
        cluster: 'hub',
        type: { group, kind, apiVersion: 'v1', namespaced: true, resource: kind },
        object: {
          metadata: { name: 'web', uid: 'uid' },
          status: { phase: 'Succeeded', conditions: [{ type, reason, status: 'False' }] },
        },
      });
    }
    expect(health('', 'Pod', 'Ready')).toBeUndefined();
    expect(health(clusterGroup, 'Placement', 'PlacementSatisfied')).toBe('error');
    expect(health(workGroup, 'ManifestWorkReplicaSet', 'ManifestworkApplied', 'Processing')).toBe(
      'warning'
    );
    expect(health(workGroup, 'ManifestWorkReplicaSet', 'ManifestworkApplied', 'Failed')).toBe(
      'error'
    );
  });

  it('shows component degradation and FleetConfig reconciliation failures even when Applied is true', () => {
    const status = (group: string, kind: string, phase: string, condition: object) =>
      statusOf({
        cluster: 'hub',
        type: { group, kind, apiVersion: group + '/v1', namespaced: false, resource: kind },
        object: {
          metadata: { uid: 'uid', name: 'demo' },
          status: { phase, conditions: [{ type: 'Applied', status: 'True' }, condition] },
        },
      });
    expect(
      status(operatorGroup, 'Klusterlet', '', { type: 'HubConnectionDegraded', status: 'True' })
    ).toBe('error');
    expect(
      status(operatorGroup, 'ClusterManager', '', {
        type: 'HubRegistrationDegraded',
        status: 'False',
      })
    ).toBe('success');
    expect(status(fleetGroup, 'Spoke', 'Unhealthy', {})).toBe('error');
    const pending = { status: 'False', wantStatus: 'True' };
    expect(status(fleetGroup, 'Hub', 'Initializing', pending)).toBe('warning');
    expect(status(fleetGroup, 'Spoke', 'Joining', pending)).toBe('warning');
    expect(status(fleetGroup, 'Hub', 'Running', pending)).toBe('error');
    expect(status(fleetGroup, 'Spoke', 'Running', { ...pending, status: 'True' })).toBe('success');
  });

  it('connects the only local agent without a configured cluster name and avoids ambiguous matches', () => {
    const f = fixture();
    const member = f.add('hub', clusterGroup, 'ManagedCluster', 'east', '', {
      spec: { managedClusterClientConfigs: [{ url: 'https://east' }] },
    });
    const first = f.add('east', operatorGroup, 'Klusterlet', 'one', '');
    const registrations = () =>
      f.graph().edges.filter(e => e.source === member && e.label === 'Registration agent');
    expect(registrations()).toEqual([expect.objectContaining({ target: first })]);
    f.add('east', operatorGroup, 'Klusterlet', 'two', '');
    expect(registrations()).toEqual([]);
  });

  it('shows pending health while OCM controllers have not yet reported conditions', () => {
    for (const [group, kind] of [
      [clusterGroup, 'Placement'],
      [clusterGroup, 'ManagedCluster'],
      [workGroup, 'ManifestWork'],
      [workGroup, 'ManifestWorkReplicaSet'],
      [addonGroup, 'ManagedClusterAddOn'],
    ]) {
      expect(
        statusOf({
          cluster: 'hub',
          type: { group, kind, apiVersion: group + '/v1', namespaced: true, resource: kind },
          object: { metadata: { uid: 'uid', name: 'new' } },
        })
      ).toBe('warning');
    }
  });

  it('keeps same-named placement decisions and namespace-scoped profiles distinct', () => {
    const f = fixture();
    const name = 'rollout';
    const mc = f.add('hub', clusterGroup, 'ManagedCluster', 'west', '');
    const profile = f.add('hub', inventoryGroup, 'ClusterProfile', 'west', 'team-a', {
      metadata: {
        labels: {
          'x-k8s.io/cluster-manager': 'open-cluster-management',
          'open-cluster-management.io/cluster-name': 'west',
          [inventoryGroup + '/inventory-member-id']: 'west-id',
        },
      },
    });
    const other = f.add('hub', inventoryGroup, 'ClusterProfile', 'west', 'team-b', {
      metadata: { labels: { [inventoryGroup + '/inventory-member-id']: 'west-id' } },
    });
    const placement = f.add('hub', clusterGroup, 'Placement', name, 'fleet');
    const decision = f.add('hub', clusterGroup, 'PlacementDecision', name, 'fleet', {
      metadata: { labels: { [clusterGroup + '/placement']: name } },
      status: { decisions: [{ clusterName: 'west' }] },
    });
    const sig = f.add('hub', inventoryGroup, 'PlacementDecision', name, 'fleet', {
      metadata: {
        ownerReferences: [
          { apiVersion: clusterGroup + '/v1beta1', kind: 'PlacementDecision', name, uid: decision },
        ],
      },
      decisions: [{ clusterProfileRef: { name: 'west', namespace: 'team-a' } }],
    });
    const edges = f.graph(false).edges;
    for (const [source, target] of [
      [placement, decision],
      [decision, mc],
      [mc, profile],
      [decision, sig],
      [sig, profile],
    ])
      expect(edges).toContainEqual(expect.objectContaining({ source, target }));
    expect(edges.some(e => e.target === other)).toBe(false);
    const sharedMember = edges.find(
      e => e.source === profile && e.label === 'Identifies member'
    ).target;
    expect(edges).toContainEqual(expect.objectContaining({ source: other, target: sharedMember }));
  });

  it('verifies both ends of a cross-cluster work relationship and keeps replaced owners separate', () => {
    const f = fixture();
    const work = f.add('hub', workGroup, 'ManifestWork', 'install', 'east');
    const otherWork = f.add('hub', workGroup, 'ManifestWork', 'install', 'west');
    for (const spoke of ['east', 'west'])
      f.add('hub', clusterGroup, 'ManagedCluster', spoke, '', {
        spec: { managedClusterClientConfigs: [{ url: 'https://' + spoke }] },
      });
    const a = f.add('east', workGroup, 'AppliedManifestWork', 'hash-install', '', {
      spec: { manifestWorkName: 'install', hubHash: 'hash-hub' },
    });
    const wrong = f.add('east', workGroup, 'AppliedManifestWork', 'another-install', '', {
      spec: { manifestWorkName: 'install', hubHash: 'hash-other' },
    });
    const owner = {
      apiVersion: workGroup + '/v1',
      kind: 'AppliedManifestWork',
      name: 'hash-install',
      uid: a,
    };
    const dep = f.add(
      'east',
      'example.io',
      'CustomWorkload',
      'web',
      'apps',
      { metadata: { ownerReferences: [owner] } },
      true
    );
    f.add('east', 'example.io', 'CustomWorkload', 'web', 'apps', {
      metadata: { ownerReferences: [owner] },
    });
    f.add(
      'west',
      'example.io',
      'CustomWorkload',
      'web',
      'apps',
      { metadata: { ownerReferences: [owner] } },
      true
    );
    const edges = f.graph().edges;
    expect(edges).toContainEqual(expect.objectContaining({ source: work, target: a }));
    expect(edges).toContainEqual(expect.objectContaining({ source: a, target: dep }));
    expect(edges.some(e => (e.source === otherWork && e.target === a) || e.target === wrong)).toBe(
      false
    );
    f.connections[1].origin = {
      cluster: 'hub',
      resource: {
        apiVersion: inventoryGroup + '/v1alpha1',
        plural: 'clusterprofiles',
        namespace: 'inventory',
        name: 'east',
        uid: 'deleted',
      },
      entryKey: 'oidc',
    };
    expect(f.graph().edges.some(e => e.source === work && e.target === a)).toBe(false);
  });

  it('keeps Work links on their originating connections across layers and watch arrival orders', () => {
    const f = fixture();
    const cluster = f.add('hub', clusterGroup, 'ManagedCluster', 'edge', '');
    const work = f.add('hub', workGroup, 'ManifestWork', 'install', 'edge');
    const uid = f.add('hub', inventoryGroup, 'ClusterProfile', 'edge', 'team', {
      metadata: { labels: { [clusterLabel]: 'edge', [managerLabel]: 'open-cluster-management' } },
    });
    const [inventory, capi] = f.connections.slice(1);
    capi.server = inventory.server;
    inventory.origin = {
      cluster: 'hub',
      entryKey: 'read-only',
      resource: {
        apiVersion: inventoryGroup + '/v1alpha1',
        plural: 'clusterprofiles',
        namespace: 'team',
        name: 'edge',
        uid,
      },
    };
    capi.origin = capiOrigin();
    function addAppliedWork(connection: ClusterConnection) {
      f.add(connection.name, workGroup, 'AppliedManifestWork', 'hash-install', '', {
        metadata: { uid: 'shared-uid' },
        spec: { manifestWorkName: 'install', hubHash: 'hash-hub' },
      });
    }

    addAppliedWork(capi);
    const initial = f.graph(false).nodes.find(n => n.item?.cluster === capi.name);
    addAppliedWork(inventory);
    const fleet = f.graph(false);
    const applied = fleet.nodes.filter(n => n.item?.type.kind === 'AppliedManifestWork');
    expect(applied).toHaveLength(2);
    expect(applied.find(n => n.id === initial.id)?.item.cluster).toBe(capi.name);
    const target = applied.find(n => n.item.cluster === inventory.name).id;
    const destinations = (graph: typeof fleet) =>
      graph.edges
        .filter(e => e.source === work && e.label === 'Applied on spoke')
        .map(e => e.target);
    expect(destinations(fleet)).toEqual([target]);
    const reversed = new Map([...f.collections].reverse());
    const related = buildTopology(f.catalogs, reversed, f.connections, true);
    expect(destinations(related)).toEqual([target]);
    expect(related.nodes.find(n => n.id === target).item.cluster).toBe(inventory.name);
    const focus = { hub: 'hub', cluster, work };
    expect(destinations(resolveFocusedRequests(f, focus))).toEqual([target]);

    // Distinct access providers on the same profile are both valid targets.
    capi.origin = { ...inventory.origin, entryKey: 'admin' };
    expect(destinations(f.graph(false)).sort()).toEqual(applied.map(n => n.id).sort());
    for (const [key, { request }] of f.collections)
      if (request.cluster === capi.name) f.collections.delete(key);
    const remaining = f.graph(false);
    expect(remaining.nodes.some(n => n.id === initial.id)).toBe(false);
    expect(destinations(remaining)).toEqual([target]);
  });

  it('does not look up a ClusterProfile for a Cluster API connection while tracing work', () => {
    const f = fixture();
    const cluster = f.add('hub', clusterGroup, 'ManagedCluster', 'edge', '', {
      spec: { managedClusterClientConfigs: [{ url: f.connections[1].server }] },
    });
    const work = f.add('hub', workGroup, 'ManifestWork', 'install', 'edge');
    f.add('hub', inventoryGroup, 'ClusterProfile', 'edge', 'team');
    f.add('east', workGroup, 'AppliedManifestWork', 'hash-install', '');
    f.connections[1].origin = capiOrigin();
    const graph = resolveFocusedRequests(f, { hub: 'hub', cluster, work });
    expect([...graph.requests.values()].map(r => r.type.kind)).not.toContain('ClusterProfile');
    expect([...graph.requests.values()].map(r => r.type.kind)).not.toContain('AppliedManifestWork');
  });

  it('connects only the publishing spoke source and ignores spoke-only labels even when set to false', () => {
    const f = fixture();
    const cluster = f.add('hub', clusterGroup, 'ManagedCluster', 'edge', '', {
      spec: { managedClusterClientConfigs: [{ url: 'https://east' }] },
      status: {
        clusterClaims: [
          { name: 'id.k8s.io', value: 'east-id' },
          { name: 'internal', value: 'private' },
          { name: 'zone', value: 'east' },
        ],
      },
    });
    f.add('east', clusterGroup, 'ClusterClaim', 'id.k8s.io', '', { spec: { value: 'old-id' } });
    const property = f.add('east', aboutGroup, 'ClusterProperty', 'id.k8s.io', '', {
      spec: { value: 'east-id' },
    });
    f.add('east', clusterGroup, 'ClusterClaim', 'internal', '', {
      metadata: { labels: { 'open-cluster-management.io/spoke-only': 'false' } },
      spec: { value: 'private' },
    });
    const zone = f.add('east', clusterGroup, 'ClusterClaim', 'zone', '', {
      spec: { value: 'east' },
    });
    const reports = () =>
      f
        .graph()
        .edges.filter(e => e.source === cluster && e.label === 'Reports claim')
        .map(e => e.target);
    expect(reports()).toEqual([]);
    f.add('east', operatorGroup, 'Klusterlet', 'agent', '', {
      spec: {
        clusterName: 'edge',
        registrationConfiguration: {
          featureGates: [{ feature: 'ClusterProperty', mode: 'Enable' }],
        },
      },
    });
    expect(reports().sort()).toEqual([zone, property].sort());
    const work = f.add('hub', workGroup, 'ManifestWork', 'install', 'edge');
    const applied = f.add('east', workGroup, 'AppliedManifestWork', 'hash-install', '', {
      spec: { manifestWorkName: 'install', hubHash: 'hash-hub' },
    });
    const trace = resolveFocusedRequests(f, { hub: 'hub', cluster, work });
    expect(
      [...trace.requests.values()].some(r => r.cluster === 'east' && r.type.kind === 'Klusterlet')
    ).toBe(true);
    expect(trace.edges.some(e => e.source === work && e.target === applied)).toBe(true);
  });

  it('uses consistent node IDs across layers even when different servers return the same UID', () => {
    const f = fixture();
    for (const connection of ['east', 'west']) {
      f.add(connection, clusterGroup, 'ManagedCluster', 'member', '', {
        metadata: { uid: 'shared-member' },
      });
    }
    const fleet = f.graph(false);
    const focused = resolveFocusedRequests(f, { hub: 'west', cluster: 'shared-member' });
    const members = fleet.nodes.filter(n => n.item?.type.kind === 'ManagedCluster');
    expect(members).toHaveLength(2);
    expect(focused.nodes.find(n => n.item?.type.kind === 'ManagedCluster')?.id).toBe(
      members.find(n => n.item.cluster === 'west').id
    );
  });

  it('opens the connection for the exact originating ClusterProfile even if the spoke is unselected', () => {
    const f = fixture();
    const uid = f.add('hub', inventoryGroup, 'ClusterProfile', 'east', 'team', {
      metadata: {
        labels: {
          'x-k8s.io/cluster-manager': 'open-cluster-management',
          'open-cluster-management.io/cluster-name': 'east',
        },
      },
    });
    f.add('hub', inventoryGroup, 'ClusterProfile', 'east', 'other');
    f.connections[1] = {
      name: 'discovered-east',
      selected: false,
      namespaces: [],
      origin: {
        cluster: 'hub',
        entryKey: 'oidc',
        resource: {
          plural: 'clusterprofiles',
          apiVersion: inventoryGroup + '/v1alpha2',
          namespace: 'team',
          name: 'east',
          uid,
        },
      },
    };
    const graph = f.graph(false);
    expect(graph.nodes.find(n => n.id === uid).connections).toEqual([
      { name: 'discovered-east', provider: 'oidc' },
    ]);
    expect(graph.nodes.filter(n => n.connections)).toHaveLength(1);
  });

  it('does not reuse the applied result of a previous work generation on a declaration', () => {
    const f = fixture();
    const conditions = [{ type: 'Applied', status: 'True', observedGeneration: 5 }];
    const work = f.add('hub', workGroup, 'ManifestWork', 'demo', 'offline', {
      metadata: { generation: 6 },
      spec: {
        workload: {
          manifests: [{ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'config' } }],
        },
      },
      status: {
        resourceStatus: {
          manifests: [
            { resourceMeta: { ordinal: 0, kind: 'ConfigMap', name: 'config' }, conditions },
          ],
        },
      },
    });
    const graph = f.graph();
    const node = () => f.graph().nodes.find(n => n.subtitle === 'Declared ConfigMap');
    expect(node().status).toBe('warning');
    expect([...graph.nodes.find(n => n.id === work).facts].join(' ')).not.toContain('Applied=True');
    conditions[0].observedGeneration = 6;
    expect(node().status).toBe('success');
    conditions.push({ type: 'Degraded', status: 'True', observedGeneration: 6 });
    expect(node().status).toBe('error');
  });

  it('retains declarations and per-manifest reports when the spoke is disconnected', () => {
    const f = fixture();
    const work = f.add('hub', workGroup, 'ManifestWork', 'web', 'offline', {
      spec: {
        workload: {
          manifests: [
            {
              apiVersion: 'apps/v1',
              kind: 'Deployment',
              metadata: { name: 'web', namespace: 'default' },
            },
          ],
        },
      },
      status: {
        resourceStatus: {
          manifests: [
            {
              resourceMeta: {
                ordinal: 0,
                group: 'apps',
                kind: 'Deployment',
                namespace: 'default',
                name: 'web',
              },
              conditions: [{ type: 'Applied', status: 'False' }],
            },
          ],
        },
      },
    });
    const graph = f.graph();
    expect([...graph.nodes.find(n => n.id === work).facts].join(' ')).toMatch(/Applied=False/);
    expect(graph.nodes.find(n => n.subtitle === 'Declared Deployment').item).toBeUndefined();
    expect(graph.requests.size).toBeGreaterThan(0);
    expect(f.graph(false).nodes.some(n => n.subtitle === 'Declared Deployment')).toBe(false);
  });

  it('drops a stale reverse ownership edge as soon as the object watch reports an owner change', () => {
    const f = fixture();
    const uid = f.add('east', workGroup, 'AppliedManifestWork', 'applied', '');
    const metadata = {
      ownerReferences: [
        { uid, kind: 'AppliedManifestWork', apiVersion: workGroup + '/v1', name: 'applied' },
      ],
    };
    const child = f.add('east', 'example.io', 'Widget', 'sample', 'apps', { metadata }, true);
    f.add('east', 'example.io', 'Widget', 'sample', 'apps');
    const graph = f.graph();
    expect(graph.edges.some(e => e.source === uid && e.target === child)).toBe(false);
    expect(graph.nodes.some(n => n.id === child)).toBe(false);
    expect(
      [...graph.requests.values()].some(r => r.name === 'sample' && r.namespace === 'apps')
    ).toBe(true);
  });

  it('finds dependents of each owner from reverse metadata without mixing up namesakes', () => {
    const f = fixture();
    // The ownership scan lists metadata; the named watch then reads the object itself.
    const dependent = (group: string, name: string, namespace: string, metadata: object) => {
      f.add('hub', group, 'Lease', name, namespace, { metadata }, true);
      return f.add('hub', group, 'Lease', name, namespace, { metadata });
    };
    const cluster = f.add('hub', clusterGroup, 'ManagedCluster', 'east', '');
    const addon = f.add('hub', addonGroup, 'ManagedClusterAddOn', 'agent', 'east');
    const namesake = f.add('hub', addonGroup, 'ManagedClusterAddOn', 'agent', 'west');
    const subscription = f.add('hub', appsGroup, 'Subscription', 'app', 'team');
    const otherSubscription = f.add('hub', appsGroup, 'Subscription', 'app', 'other');
    const owned = dependent('example.io', 'owned', 'east', {
      ownerReferences: [
        { apiVersion: addonGroup + '/v1', kind: 'ManagedClusterAddOn', name: 'agent', uid: addon },
      ],
    });
    const managed = dependent('example.io', 'managed', 'apps', {
      labels: {
        'open-cluster-management.io/addon-name': 'agent',
        'open-cluster-management.io/addon-namespace': 'east',
      },
    });
    const deployed = dependent('example.io', 'deployed', 'apps', {
      annotations: { [appsGroup + '/hosting-subscription']: 'team/app' },
    });
    const registration = dependent('coordination.k8s.io', 'heartbeat', 'east', {
      labels: { [clusterLabel]: 'east' },
    });
    const { edges } = f.graph();
    for (const [source, target, label] of [
      [addon, owned, 'Owns'],
      [addon, managed, 'Manages'],
      [subscription, deployed, 'Deploys'],
      [cluster, registration, 'Registration resource'],
    ])
      expect(edges).toContainEqual(expect.objectContaining({ source, target, label }));
    expect(edges.some(e => e.source === namesake || e.source === otherSubscription)).toBe(false);
  });

  it('links only the managed account that supplied a synced profile credential', () => {
    const f = fixture();
    const group = 'authentication.open-cluster-management.io';
    const profile = f.add('hub', inventoryGroup, 'ClusterProfile', 'edge', 'team', {
      metadata: { labels: { [clusterLabel]: 'edge', [managerLabel]: 'open-cluster-management' } },
    });
    const account = f.add('hub', group, 'ManagedServiceAccount', 'read-only', 'edge');
    const namesake = f.add('hub', group, 'ManagedServiceAccount', 'read-only', 'west');
    const metadata = {
      labels: { [group + '/synced-from']: 'edge-read-only' },
      ownerReferences: [
        {
          apiVersion: inventoryGroup + '/v1alpha1',
          kind: 'ClusterProfile',
          name: 'edge',
          uid: profile,
        },
      ],
    };
    f.add('hub', '', 'Secret', 'token', 'team', { metadata }, true);
    const secret = f.add('hub', '', 'Secret', 'token', 'team', { metadata });
    const supplied = f.graph().edges.filter(e => e.label === 'Supplies profile credential');
    expect(supplied).toEqual([expect.objectContaining({ source: account, target: secret })]);
    expect(supplied.some(e => e.source === namesake)).toBe(false);
  });

  it('resolves reported packages and permissions on the registered spoke, even when the hub has an object at the same address', () => {
    const f = fixture();
    f.add('hub', clusterGroup, 'ManagedCluster', 'east', '', {
      spec: { managedClusterClientConfigs: [{ url: 'https://east' }] },
    });
    const roleGroup = 'rbac.authorization.k8s.io';
    const permission = f.add(
      'hub',
      'rbac.open-cluster-management.io',
      'ClusterPermission',
      'read',
      'east',
      { status: { resourceStatus: { roles: [{ name: 'viewer', namespace: 'ns' }] } } }
    );
    const role = f.add('east', roleGroup, 'Role', 'viewer', 'ns');
    const duplicate = f.add('hub', roleGroup, 'Role', 'viewer', 'ns');
    const subscription = f.add('hub', appsGroup, 'SubscriptionStatus', 'packages', 'east', {
      metadata: { labels: { [appsGroup + '/cluster']: 'east' } },
      statuses: {
        packages: [
          { apiVersion: roleGroup + '/v1', kind: 'Role', name: 'viewer', namespace: 'ns' },
        ],
      },
    });
    const { edges } = f.graph();
    for (const source of [permission, subscription]) {
      expect(edges).toContainEqual(expect.objectContaining({ source, target: role }));
      expect(edges.some(e => e.source === source && e.target === duplicate)).toBe(false);
    }
  });

  it('never requests a namespaced collection when the namespace filter and allowed namespaces are disjoint', () => {
    const f = fixture();
    f.connections[0].noNamespaces = true;
    f.add('hub', clusterGroup, 'Placement', 'sample', 'team');
    f.add('hub', clusterGroup, 'ManagedCluster', 'east', '');
    const requests = [...f.graph().requests.values()];
    expect(requests.some(r => r.type.namespaced)).toBe(false);
    expect(requests.some(r => r.type.kind === 'ManagedCluster')).toBe(true);
  });

  it('resolves current and legacy add-on configuration, including a hosted work in a different namespace', () => {
    const f = fixture();
    const cfg = f.add('hub', addonGroup, 'AddOnDeploymentConfig', 'custom', 'settings');
    const mca = f.add('hub', addonGroup, 'ManagedClusterAddOn', 'agent', 'east', {
      spec: {
        configs: [
          {
            group: addonGroup,
            resource: 'addondeploymentconfigs',
            name: 'custom',
            namespace: 'settings',
          },
        ],
      },
    });
    const cma = f.add('hub', addonGroup, 'ClusterManagementAddOn', 'agent', '', {
      spec: {
        supportedConfigs: [
          {
            group: addonGroup,
            resource: 'addondeploymentconfigs',
            defaultConfig: { name: 'custom', namespace: 'settings' },
          },
        ],
      },
    });
    const hosted = f.add('hub', workGroup, 'ManifestWork', 'agent-work', 'west', {
      metadata: {
        labels: {
          'open-cluster-management.io/addon-name': 'agent',
          'open-cluster-management.io/addon-namespace': 'east',
        },
      },
    });
    const graph = f.graph(false);
    for (const [source, target] of [
      [mca, cfg],
      [cma, cfg],
      [cma, mca],
      [mca, hosted],
    ])
      expect(graph.edges).toContainEqual(expect.objectContaining({ source, target }));
  });
});

it('retains both ways to verify a delivery and omits siblings and recreated Pods', () => {
  const edges = [
    ['rs', 'placement', 'Uses placement'],
    ['rs', 'work', 'Creates work'],
    ['work', 'applied', 'Applied on spoke'],
    ['work', 'app', 'Live object at declared address'],
    ['applied', 'app', 'Applied resource'],
    ['app', 'pod', 'Owns'],
    ['app', 'other', 'Owns'],
  ].map(([source, target, label]) => ({ source, target, label }));
  expect(distributionPath(edges, 'placement', 'pod')).toEqual(
    new Set(['placement', 'rs', 'work', 'applied', 'app', 'pod'])
  );
  expect(distributionPath(edges, 'work', 'old-uid').size).toBe(0);
  expect(distributionPath(edges, 'rs', 'work')).toEqual(new Set(['rs', 'work']));
});
