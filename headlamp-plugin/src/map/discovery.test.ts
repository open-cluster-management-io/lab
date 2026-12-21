import { expect, it, vi } from 'vitest';
import { discoverResources } from './discovery';

const request = vi.hoisted(() => vi.fn());
vi.mock('@kinvolk/headlamp-plugin/lib', () => ({ ApiProxy: { clusterRequest: request } }));

it('uses the preferred served version per resource and retains older-only kinds when legacy discovery is partial', async () => {
  const versions = ['inventory.example/v1', 'inventory.example/v1alpha1'];
  const resource = (name: string, kind: string) => ({
    name,
    kind,
    namespaced: true,
    verbs: ['list', 'watch'],
  });
  const responses: Record<string, unknown> = {
    '/api': { kind: 'APIVersions' },
    '/api/v1': { resources: [] },
    '/apis': {
      kind: 'APIGroupList',
      groups: [
        {
          preferredVersion: { groupVersion: versions[0] },
          versions: [...versions, 'inventory.example/v0']
            .reverse()
            .map(groupVersion => ({ groupVersion })),
        },
      ],
    },
    ['/apis/' + versions[0]]: {
      resources: [resource('profiles', 'Profile'), resource('profiles/status', 'Profile')],
    },
    ['/apis/' + versions[1]]: {
      resources: [resource('profiles', 'Profile'), resource('placements', 'Placement')],
    },
  };
  request.mockImplementation(async (path: string) => {
    if (!responses[path]) throw Error('Forbidden');
    return responses[path];
  });
  const catalog = await discoverResources('hub', new AbortController().signal);
  expect(catalog.types.map(t => [t.resource, t.apiVersion])).toEqual([
    ['profiles', versions[0]],
    ['placements', versions[1]],
  ]);
  expect(catalog.errors).toEqual(['inventory.example/v0 discovery: Forbidden']);
});

it('retains the previous API kinds during a transport failure and removes them after access is denied', async () => {
  const previous = {
    types: [
      {
        group: 'example.io',
        apiVersion: 'example.io/v1',
        kind: 'Widget',
        resource: 'widgets',
        namespaced: true,
      },
    ],
    errors: [],
  };
  let status = 503;
  request.mockImplementation(async path => {
    if (path === '/api') return { kind: 'APIGroupDiscoveryList', items: [] };
    throw Object.assign(new Error('unavailable'), { status });
  });
  const signal = new AbortController().signal;
  const retry = await discoverResources('hub', signal, previous);
  expect(retry.types).toEqual(previous.types);
  expect(retry.reconnecting).toHaveLength(1);
  status = 403;
  const denied = await discoverResources('hub', signal, retry);
  expect(denied.types).toEqual([]);
  expect(denied.errors).toHaveLength(1);
});

it('bounds legacy discovery across connections and reuses successful inventories until the versions or their lifetime change', async () => {
  let version = 'v1';
  let reads = 0;
  let active = 0;
  let peak = 0;
  let accept: string;
  request.mockImplementation(async (path, options) => {
    if (path === '/api') return { kind: 'APIGroupDiscoveryList', items: [] };
    if (path === '/apis') {
      accept = options.headers.Accept;
      return {
        kind: 'APIGroupList',
        groups: Array.from({ length: 12 }, (_, i) => ({
          versions: [{ groupVersion: 'sample' + i + '/' + version }],
        })),
      };
    }
    reads++;
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 1));
    active--;
    return { resources: [{ name: 'widgets', kind: 'Widget', namespaced: true, verbs: ['list'] }] };
  });
  const signal = new AbortController().signal;
  const [hub] = await Promise.all(['hub', 'east', 'west'].map(c => discoverResources(c, signal)));
  expect(peak).toBe(4);
  expect(accept.indexOf('v=v2;')).toBeLessThan(accept.indexOf('v=v2beta1;'));
  expect(accept).toContain('v=v2beta1;as=APIGroupDiscoveryList');
  expect(reads).toBe(36);
  expect((await discoverResources('hub', signal, hub)).types).toEqual(hub.types);
  expect(reads).toBe(36);
  version = 'v2';
  const changed = await discoverResources('hub', signal, hub);
  expect(changed.types.every(t => t.apiVersion.endsWith('/v2'))).toBe(true);
  expect(reads).toBe(48);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 300001);
  try {
    await discoverResources('hub', signal, changed);
    expect(reads).toBe(60);
  } finally {
    clock.mockRestore();
  }
});
