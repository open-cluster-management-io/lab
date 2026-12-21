import { afterEach, expect, it, vi } from 'vitest';
import { subscribeFleet } from './inventory';
import { clusterGroup, statusOf } from './resources';

const api = vi.hoisted(() => ({ clusterRequest: vi.fn(), stream: vi.fn() }));
vi.mock('@kinvolk/headlamp-plugin/lib', () => ({ ApiProxy: api }));
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('shares watches between map sources and releases only the collections that lose their last subscriber', async () => {
  vi.useFakeTimers();
  const group = (name: string, version: string, resources: [string, string, string][]) => ({
    metadata: { name },
    versions: [
      {
        version,
        resources: resources.map(([resource, kind, scope]) => ({
          resource,
          responseKind: { kind },
          scope,
          verbs: ['list', 'watch'],
        })),
      },
    ],
  });
  const core = group('', 'v1', [['pods', 'Pod', 'Namespaced']]);
  const ocm = group(clusterGroup, 'v1', [
    ['managedclusters', 'ManagedCluster', 'Cluster'],
    ['placements', 'Placement', 'Namespaced'],
  ]);
  api.clusterRequest.mockImplementation(async (path: string) => {
    if (path === '/api' || path === '/apis')
      return { kind: 'APIGroupDiscoveryList', items: [path === '/api' ? core : ocm] };
    return { metadata: { resourceVersion: '1' }, items: [] };
  });
  const cancel = vi.fn();
  api.stream.mockReturnValue({ cancel });
  const connections = [{ name: 'hub', selected: true, namespaces: ['team'] }];
  const releaseBase = subscribeFleet(connections, 'fleet', vi.fn());
  await vi.advanceTimersByTimeAsync(100);
  const releaseExpanded = subscribeFleet(connections, 'related', vi.fn());
  await vi.advanceTimersByTimeAsync(100);
  const paths = api.clusterRequest.mock.calls.map(([path]) => path as string);
  expect(paths.filter(p => p === '/apis')).toHaveLength(1);
  expect(paths.filter(p => p.includes('/managedclusters?'))).toHaveLength(1);
  expect(paths.some(p => p.includes('/namespaces/team/pods?'))).toBe(true);
  expect(paths.some(p => p.includes('/v1/pods?'))).toBe(false);
  const metadataRequest = api.clusterRequest.mock.calls.find(([p]) => p.includes('/pods?'))[1];
  expect(metadataRequest.headers.Accept).toContain('PartialObjectMetadataList');
  releaseExpanded();
  await vi.advanceTimersByTimeAsync(100);
  expect(metadataRequest.signal.aborted).toBe(true);
  expect(cancel).not.toHaveBeenCalled();
  releaseBase();
  expect(cancel).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it('refreshes selected details without publishing a layout for heartbeats, failed watches or identical relists', async () => {
  vi.useFakeTimers();
  const mc = {
    metadata: { name: 'east', uid: 'east-id', resourceVersion: '1' },
    status: {
      conditions: [
        {
          type: 'ManagedClusterConditionAvailable',
          status: 'True',
          message: 'initial',
        },
      ],
    },
  };
  const type = {
    resource: 'managedclusters',
    responseKind: { kind: 'ManagedCluster' },
    scope: 'Cluster',
    verbs: ['list', 'watch'],
  };
  api.clusterRequest.mockImplementation(async path => {
    if (path === '/api' || path === '/apis')
      return {
        kind: 'APIGroupDiscoveryList',
        items:
          path === '/api'
            ? []
            : [
                {
                  metadata: { name: clusterGroup },
                  versions: [{ version: 'v1', resources: [type] }],
                },
              ],
      };
    return {
      metadata: { resourceVersion: mc.metadata.resourceVersion },
      items: [structuredClone(mc)],
    };
  });
  api.stream.mockReturnValue({ cancel: vi.fn() });
  const render = vi.fn();
  const stop = subscribeFleet(
    [{ name: 'hub', selected: true, namespaces: [] }],
    'overview',
    render
  );
  await vi.advanceTimersByTimeAsync(200);
  const details = render.mock.lastCall[1];
  const draws = render.mock.calls.length;
  mc.status.conditions[0].message = 'heartbeat';
  mc.metadata.resourceVersion = '2';
  api.stream.mock.calls[0][1]({ type: 'MODIFIED', object: structuredClone(mc) });
  await vi.advanceTimersByTimeAsync(100);
  expect(details.node('east-id').item.object.status.conditions[0].message).toBe('heartbeat');
  api.stream.mock.calls[0][2].failCb();
  await vi.advanceTimersByTimeAsync(100);
  expect([...details.node('east-id').facts].join()).toContain('Reconnecting');
  await vi.advanceTimersByTimeAsync(61000);
  expect(render).toHaveBeenCalledTimes(draws);
  expect([...details.node('east-id').facts].join()).not.toContain('Reconnecting');
  mc.status.conditions[0].status = 'False';
  mc.metadata.resourceVersion = '3';
  api.stream.mock.lastCall[1]({ type: 'MODIFIED', object: structuredClone(mc) });
  await vi.advanceTimersByTimeAsync(100);
  expect(render).toHaveBeenCalledTimes(draws + 1);
  stop();
});

it('bounds reverse metadata scans across clusters, spreads refreshes, and cancels queued scans when hidden', async () => {
  vi.useFakeTimers();
  const reads: { cluster: string; time: number; finish: () => void }[] = [];
  const kinds = ['pod', 'service', 'secret', 'configmap'];
  api.clusterRequest.mockImplementation(async (path, options) => {
    if (path === '/api' || path === '/apis') {
      const names = path === '/api' ? kinds : ['managedcluster'];
      return {
        kind: 'APIGroupDiscoveryList',
        items: [
          {
            metadata: { name: path === '/api' ? '' : clusterGroup },
            versions: [
              {
                version: 'v1',
                resources: names.map(name => ({
                  scope: 'Cluster',
                  resource: name + 's',
                  responseKind: { kind: name === 'managedcluster' ? 'ManagedCluster' : name },
                  verbs: ['list', 'watch'],
                })),
              },
            ],
          },
        ],
      };
    }
    if (options.headers?.Accept.includes('PartialObjectMetadataList')) {
      await new Promise<void>(finish =>
        reads.push({ cluster: options.cluster, time: Date.now(), finish })
      );
    }
    return { items: [], metadata: { resourceVersion: '1' } };
  });
  api.stream.mockReturnValue({ cancel: vi.fn() });
  const stop = subscribeFleet(
    ['one', 'two', 'three'].map(name => ({ name, selected: true, namespaces: [] })),
    'related',
    vi.fn()
  );
  await vi.advanceTimersByTimeAsync(100);
  expect(reads).toHaveLength(4);
  for (let n = 0; n < 8; n++) {
    reads[n].finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toHaveLength(n + 5);
  }
  for (const read of reads.slice(8)) read.finish();
  await vi.advanceTimersByTimeAsync(65000);
  // Twelve kinds at one request every 25 seconds instead of a simultaneous relist.
  expect(reads).toHaveLength(14);
  expect(reads[13].time - reads[12].time).toBe(25000);
  expect(new Set(reads.slice(0, 12).map(read => read.cluster)).size).toBe(3);
  stop();
  reads.slice(12).forEach(read => read.finish());
  await vi.advanceTimersByTimeAsync(300000);
  expect(reads).toHaveLength(14);
  expect(vi.getTimerCount()).toBe(0);
});

it('refreshes Map badges for reason-only failures and native workload conditions', async () => {
  vi.useFakeTimers();
  const group = 'work.open-cluster-management.io';
  const rollout = {
    metadata: { uid: 'rs', name: 'rollout', namespace: 'team', resourceVersion: '1' },
    status: {
      conditions: [
        { type: 'PlacementVerified', status: 'True' },
        { type: 'ManifestworkApplied', status: 'True' },
        { type: 'PlacementRolledOut', status: 'False', reason: 'Progressing' },
      ],
    },
  };
  const pod = {
    metadata: { name: 'worker', namespace: 'team', uid: 'pod', resourceVersion: '1' },
    status: {
      phase: 'Running',
      conditions: [{ type: 'Ready', status: 'True' }],
    },
  };
  const job = {
    metadata: { name: 'backup', namespace: 'team', uid: 'job', resourceVersion: '1' },
    status: { conditions: [{ type: 'Failed', status: 'False' }] },
  };
  const addon = {
    metadata: { name: 'health', namespace: 'east', uid: 'addon', resourceVersion: '1' },
    status: {
      conditions: [
        { type: 'Available', status: 'True' },
        { type: 'Progressing', status: 'False', reason: 'Completed' },
      ],
    },
  };
  const applied = {
    metadata: { name: 'work', uid: 'work' },
    status: {
      appliedResources: [
        { group: '', resource: 'pods', name: 'worker', namespace: 'team', uid: 'pod' },
        { group: 'batch', resource: 'jobs', name: 'backup', namespace: 'team', uid: 'job' },
      ],
    },
  };
  const resource = (kind: string, plural: string, namespaced: boolean) => ({
    responseKind: { kind },
    resource: plural,
    scope: namespaced ? 'Namespaced' : 'Cluster',
    verbs: ['list', 'watch'],
  });
  api.clusterRequest.mockImplementation(async (path, options) => {
    if (path === '/api' || path === '/apis') {
      const core = path === '/api';
      return {
        kind: 'APIGroupDiscoveryList',
        items: [
          {
            metadata: { name: core ? '' : group },
            versions: [
              {
                version: 'v1',
                resources: core
                  ? [resource('Pod', 'pods', true)]
                  : [
                      resource('ManifestWorkReplicaSet', 'manifestworkreplicasets', true),
                      resource('AppliedManifestWork', 'appliedmanifestworks', false),
                    ],
              },
            ],
          },
          ...(!core
            ? [
                {
                  metadata: { name: 'batch' },
                  versions: [{ version: 'v1', resources: [resource('Job', 'jobs', true)] }],
                },
                {
                  metadata: { name: 'addon.open-cluster-management.io' },
                  versions: [
                    {
                      version: 'v1beta1',
                      resources: [resource('ManagedClusterAddOn', 'managedclusteraddons', true)],
                    },
                  ],
                },
              ]
            : []),
        ],
      };
    }
    const items = path.includes('/manifestworkreplicasets?')
      ? [rollout]
      : path.includes('/appliedmanifestworks?')
      ? [applied]
      : path.includes('/managedclusteraddons?')
      ? [addon]
      : path.includes('/jobs?')
      ? [job]
      : !options.headers
      ? [pod]
      : [];
    return { metadata: { resourceVersion: '1' }, items: structuredClone(items) };
  });
  api.stream.mockReturnValue({ cancel: vi.fn() });
  const render = vi.fn();
  const stop = subscribeFleet([{ name: 'one', selected: true, namespaces: [] }], 'related', render);
  try {
    await vi.advanceTimersByTimeAsync(500);
    const draws = render.mock.calls.length;
    const details = render.mock.lastCall[1];
    expect(statusOf(details.node('rs').item)).toBe('warning');
    const stream = (path: string) => api.stream.mock.calls.find(([p]) => p.includes(path))[1];
    rollout.status.conditions[2].reason = 'Failed';
    rollout.metadata.resourceVersion = '2';
    stream('/manifestworkreplicasets?')({ type: 'MODIFIED', object: structuredClone(rollout) });
    await vi.advanceTimersByTimeAsync(100);
    expect(statusOf(details.node('rs').item)).toBe('error');
    expect(render).toHaveBeenCalledTimes(draws + 1);
    pod.status.conditions[0].status = 'False';
    pod.metadata.resourceVersion = '2';
    stream('/pods?')({ type: 'MODIFIED', object: structuredClone(pod) });
    await vi.advanceTimersByTimeAsync(100);
    expect(render).toHaveBeenCalledTimes(draws + 2);
    expect(statusOf(details.node('pod').item)).toBeUndefined();
    job.metadata.resourceVersion = '2';
    job.status.conditions[0].status = 'True';
    stream('/jobs?')({ type: 'MODIFIED', object: structuredClone(job) });
    await vi.advanceTimersByTimeAsync(100);
    expect(render).toHaveBeenCalledTimes(draws + 3);
    expect(statusOf(details.node('addon').item)).toBe('success');
    addon.metadata.resourceVersion = '2';
    addon.status.conditions[1].reason = 'ConfigurationUnsupported';
    stream('/managedclusteraddons?')({ type: 'MODIFIED', object: structuredClone(addon) });
    await vi.advanceTimersByTimeAsync(100);
    expect(render).toHaveBeenCalledTimes(draws + 4);
    expect(statusOf(details.node('addon').item)).toBe('error');
  } finally {
    stop();
  }
});
