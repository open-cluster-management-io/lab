import { afterEach, describe, expect, it, vi } from 'vitest';
import { MetadataScanner } from './metadataScanner';
import { watchCollection } from './watch';

const api = vi.hoisted(() => ({ clusterRequest: vi.fn(), stream: vi.fn() }));
vi.mock('@kinvolk/headlamp-plugin/lib', () => ({ ApiProxy: api }));
const request = {
  cluster: 'west',
  type: {
    group: 'apps',
    apiVersion: 'apps/v1',
    resource: 'deployments',
    kind: 'Deployment',
    namespaced: true,
  },
  namespace: 'team',
};
const obj = (uid: string) => ({ metadata: { uid, name: 'web' } });
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('Map collection watch', () => {
  it('reads every page, watches from the list version, and discards events after unsubscribe', async () => {
    const send = vi.fn();
    const cancel = vi.fn();
    api.clusterRequest
      .mockResolvedValueOnce({
        items: [obj('first')],
        metadata: { continue: 'next', resourceVersion: '7' },
      })
      .mockResolvedValueOnce({ items: [obj('second')], metadata: { resourceVersion: '7' } });
    api.stream.mockReturnValue({ cancel });
    const stop = watchCollection(request, send);
    await vi.waitFor(() => expect(api.stream).toHaveBeenCalledOnce());
    const [url, event] = api.stream.mock.calls[0];
    expect(url).toContain('resourceVersion=7');
    expect(api.clusterRequest.mock.calls[1][0]).toContain('continue=next');
    expect(send.mock.lastCall[0].items).toHaveLength(2);
    event({ type: 'DELETED', object: obj('first') });
    expect(send.mock.lastCall[0].items).toEqual([obj('second')]);
    stop();
    expect(cancel).toHaveBeenCalledOnce();
    event({ type: 'ADDED', object: obj('late') });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('relists after an expired watch and drops old results when read access is revoked', async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const cancel = vi.fn();
    api.clusterRequest
      .mockResolvedValueOnce({ items: [obj('old')], metadata: { resourceVersion: '9' } })
      .mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }));
    api.stream.mockReturnValue({ cancel });
    const stop = watchCollection(request, send);
    await vi.advanceTimersByTimeAsync(0);
    api.stream.mock.calls[0][1]({ type: 'ERROR', object: { code: 410, reason: 'Expired' } });
    expect(send.mock.lastCall[0]).toMatchObject({
      items: [obj('old')],
      loaded: true,
      reconnecting: '410 Expired',
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(send.mock.lastCall[0]).toMatchObject({ items: [], error: '403 Forbidden' });
    stop();
    await vi.advanceTimersByTimeAsync(60000);
    expect(api.clusterRequest).toHaveBeenCalledTimes(2);
  });

  it('retains the last complete list across a failed relist and replaces it when the watch resumes', async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    api.clusterRequest
      .mockResolvedValueOnce({ items: [obj('old')], metadata: { resourceVersion: '1' } })
      .mockRejectedValueOnce(Object.assign(new Error('Unavailable'), { status: 503 }))
      .mockResolvedValueOnce({ items: [obj('new')], metadata: { resourceVersion: '2' } });
    api.stream.mockReturnValue({ cancel: vi.fn() });
    const stop = watchCollection(request, send);
    await vi.advanceTimersByTimeAsync(0);
    api.stream.mock.calls[0][2].failCb();
    await vi.advanceTimersByTimeAsync(1000);
    expect(send.mock.lastCall[0]).toEqual({
      items: [obj('old')],
      loaded: true,
      reconnecting: '503 Unavailable',
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(send.mock.lastCall[0]).toEqual({ items: [obj('new')], loaded: true });
    stop();
  });

  it('renews an idle watch before the remote timeout without reporting a disconnect', async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const cancel = vi.fn();
    api.clusterRequest.mockResolvedValue({ items: [obj('a')], metadata: { resourceVersion: '9' } });
    api.stream.mockReturnValue({ cancel });
    const stop = watchCollection(request, send);
    await vi.advanceTimersByTimeAsync(0);
    const url = new URL(api.stream.mock.calls[0][0], 'https://hub');
    await vi.advanceTimersByTimeAsync(Number(url.searchParams.get('timeoutSeconds')) * 1000);
    expect(cancel).toHaveBeenCalledOnce();
    expect(api.stream).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.every(([state]) => state.loaded && !state.reconnecting)).toBe(true);
    stop();
  });

  it('backs off repeated watch failures even when the preceding list succeeds', async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    api.clusterRequest.mockResolvedValue({ items: [], metadata: { resourceVersion: '9' } });
    api.stream.mockImplementation((_path, _event, options) => {
      options.connectCb?.();
      return { cancel: vi.fn() };
    });
    const stop = watchCollection(request, send);
    await vi.advanceTimersByTimeAsync(0);
    for (const delay of [1000, 2000, 4000]) {
      const count = api.clusterRequest.mock.calls.length;
      api.stream.mock.lastCall[2].failCb();
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(api.clusterRequest).toHaveBeenCalledTimes(count);
      await vi.advanceTimersByTimeAsync(1);
      expect(api.clusterRequest).toHaveBeenCalledTimes(count + 1);
    }
    api.stream.mock.lastCall[1]({ type: 'MODIFIED', object: obj('current') });
    api.stream.mock.lastCall[2].failCb();
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.clusterRequest).toHaveBeenCalledTimes(5);
    stop();
  });

  it('reads a referenced Secret by name when only get is permitted, negotiating metadata on both requests', async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    api.clusterRequest
      .mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }))
      .mockResolvedValueOnce(obj('secret'));
    const stop = watchCollection(
      {
        ...request,
        name: 'token',
        type: { ...request.type, group: '', apiVersion: 'v1', kind: 'Secret', resource: 'secrets' },
      },
      send
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(api.clusterRequest.mock.calls[1][0]).toBe('/api/v1/namespaces/team/secrets/token');
    expect(api.clusterRequest.mock.calls.map(([, options]) => options.headers.Accept)).toEqual([
      'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1',
      'application/json;as=PartialObjectMetadata;g=meta.k8s.io;v=v1',
    ]);
    expect(send.mock.lastCall[0].items).toEqual([obj('secret')]);
    expect(api.stream).not.toHaveBeenCalled();
    stop();
  });
});

it('refreshes other metadata even when the oldest request is still running', async () => {
  vi.useFakeTimers();
  const scanner = new MetadataScanner();
  let resolve: () => void;
  const slow = vi.fn(
    () =>
      new Promise<void>(done => {
        resolve = done;
      })
  );
  const fast = vi.fn(async () => {});
  const close = [scanner.subscribe(slow), scanner.subscribe(fast)];
  await vi.advanceTimersByTimeAsync(300000);
  expect(slow).toHaveBeenCalledTimes(1);
  expect(fast.mock.calls.length).toBeGreaterThan(1);
  close.forEach(fn => fn());
  resolve();
  await vi.advanceTimersByTimeAsync(300000);
  expect(vi.getTimerCount()).toBe(0);
});
