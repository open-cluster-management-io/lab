import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../test/i18n';
import {
  hubListState,
  isResourceListLoading,
  readableItems,
  ResourceErrorNotice,
  ResourceListState,
  scopedList,
  signedInItems,
} from './ResourceState';

vi.mock('@kinvolk/headlamp-plugin/lib', () => ({
  useTranslation: () => ({ t: i18n.t.bind(i18n) }),
}));

vi.mock('@kinvolk/headlamp-plugin/lib/components/common', () => ({
  Loader: ({ title }: { title: string }) => <p>{title}</p>,
}));

afterEach(cleanup);

function renderList(status: number, items: string[]) {
  return render(
    <ResourceListState
      result={{ items, error: { status, message: 'The API request failed.' } }}
      resource="cluster claims"
      empty="No cluster claims found."
    >
      {claims => <p>{claims.join(', ')}</p>}
    </ResourceListState>
  );
}

describe('ResourceListState', () => {
  it('keeps readable hubs visible when another hub needs sign-in or is still loading', () => {
    const east = { cluster: 'east' };
    const west = { cluster: 'west' };
    const denied = { cluster: 'east', status: 401, message: 'expired' };
    const result = {
      items: [east, west],
      clusterResults: { east: { error: denied }, west: { isSuccess: true } },
      error: denied,
      errors: [denied],
    };
    expect(signedInItems(result)).toEqual([west]);
    expect(signedInItems({ items: [east], error: { status: 401, message: 'expired' } })).toEqual(
      []
    );
    expect(isResourceListLoading({ items: [west], error: null, isLoading: true })).toBe(true);
    expect(isResourceListLoading({ items: [west], error: null, isFetching: true })).toBe(false);
  });

  it('reports unscoped transport errors for missing results without hiding completed hubs', () => {
    const result = {
      items: [{ cluster: 'west' }],
      error: new TypeError('Failed to fetch'),
      clusterResults: { west: { isSuccess: true } },
    };
    expect(hubListState(result, 'east')).toBe('unavailable');
    expect(hubListState(result, 'west')).toBe('ready');
  });

  it('waits for the first namespace response even when Headlamp marks placeholders successful', () => {
    const pending = {
      items: [],
      error: null,
      isSuccess: true,
      isFetching: true,
      hasCompleteSnapshot: false,
      clusterResults: {},
    };
    expect(scopedList(pending, 'east').error).toBeNull();
    expect(hubListState({ ...pending, items: null }, 'east')).toBe('loading');
    const partial = { ...pending, items: ['west'], clusterResults: { west: { isSuccess: true } } };
    expect(isResourceListLoading(partial)).toBe(true);
    expect(hubListState(partial, 'east')).toBe('loading');
    expect(hubListState(partial, 'west')).toBe('ready');
    expect(hubListState({ ...partial, hasCompleteSnapshot: undefined }, 'east')).toBe('loading');
    expect(hubListState({ ...partial, hasCompleteSnapshot: true }, 'east')).toBe('unavailable');
  });

  it('finishes collection after an optional API returns 404 without a snapshot', () => {
    const missing = {
      items: [],
      error: null,
      errors: [{ status: 404, cluster: 'east', message: 'Not found' }],
      isFetching: false,
      hasCompleteSnapshot: false,
    };
    expect(isResourceListLoading(missing)).toBe(false);
    expect(hubListState(missing, 'east')).toBe('unavailable');
  });

  it('finishes a multi-hub list even when one hub has no permitted namespace', () => {
    const result = {
      items: ['west'],
      error: null,
      clusterResults: { west: { isSuccess: true } },
    };
    expect(hubListState(result, 'east')).toBe('loading');
    expect(hubListState({ ...result, isSuccess: true }, 'east')).toBe('unavailable');
    expect(hubListState({ ...result, isSuccess: true }, 'west')).toBe('ready');
  });

  it('distinguishes a namespace excluded by the connection from a permitted empty list', () => {
    const list = (clusterResults: Record<string, unknown>) => (
      <ResourceListState
        result={scopedList({ items: [], error: null, isSuccess: true, clusterResults }, 'hub')}
        resource="ManifestWorks"
        empty="No work"
      >
        {() => null}
      </ResourceListState>
    );
    const view = render(list({}));
    expect(screen.getByRole('alert').textContent).toContain(
      'No permitted namespace for ManifestWorks'
    );
    expect(screen.queryByText('No work')).toBeNull();
    view.rerender(list({ hub: { items: [], isSuccess: true } }));
    expect(screen.getByText('No work')).toBeTruthy();
  });

  it('waits for pending requests before showing the empty state and keeps available rows', () => {
    function list(items: string[], isFetching: boolean) {
      return (
        <ResourceListState
          result={{ items, error: null, isFetching }}
          resource="cluster claims"
          empty="No cluster claims found."
        >
          {claims => <p>{claims.join(', ')}</p>}
        </ResourceListState>
      );
    }

    const view = render(list([], true));
    expect(screen.getByText('Loading cluster claims…')).toBeTruthy();
    expect(screen.queryByText('No cluster claims found.')).toBeNull();

    view.rerender(list(['readable-claim'], true));
    expect(screen.getByText('readable-claim')).toBeTruthy();
    expect(screen.queryByText('Loading cluster claims…')).toBeNull();

    view.rerender(list([], false));
    expect(screen.getByText('No cluster claims found.')).toBeTruthy();
  });

  it('explains partial access in Japanese and preserves the resource name', async () => {
    await i18n.changeLanguage('ja');
    try {
      render(
        <ResourceErrorNotice
          error={{ status: 403, message: 'Forbidden' }}
          resource="ManifestWork"
          hasData
        />
      );
      expect(screen.getByRole('alert').textContent).toBe(
        '一部のManifestWorkへのアクセスが拒否されました。閲覧できる結果のみ表示しています。'
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('keeps readable results when part of the list returns 404', () => {
    renderList(404, ['readable-claim']);

    expect(screen.getByText('readable-claim')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Updates for cluster claims');
  });

  it('shows a not-found notice when a 404 has no results', () => {
    renderList(404, []);

    expect(screen.getByRole('alert').textContent).toBe('cluster claims could not be found.');
  });

  it('requires sign-in when the API returns 401', () => {
    renderList(401, ['cached-claim']);

    expect(screen.queryByText('cached-claim')).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('Sign in to read cluster claims.');
  });
});

it('keeps a disconnected snapshot visible but withholds estimates until that hub recovers', () => {
  const failure = { cluster: 'east', message: 'WATCH forbidden', status: 403 };
  const result = {
    items: ['cached'],
    error: null,
    isSuccess: true,
    watchErrors: [failure],
    clusterResults: {
      east: { isSuccess: true, watchErrors: [failure] },
      west: { isSuccess: true },
    },
  };
  expect(hubListState(result, 'east')).toBe('unavailable');
  expect(hubListState(result, 'west')).toBe('ready');
  expect(readableItems(scopedList(result, 'east'))).toEqual([]);
  const view = render(
    <ResourceListState resource="works" result={result} empty="empty">
      {items => <p>{items[0]}</p>}
    </ResourceListState>
  );
  expect(screen.getByRole('alert').textContent).toContain('east / works');
  expect(screen.getByText('cached')).toBeTruthy();
  view.rerender(
    <ResourceListState resource="works" result={{ ...result, items: [] }} empty="empty">
      {() => null}
    </ResourceListState>
  );
  expect(screen.queryByText('empty')).toBeNull();
  const recovered = { items: ['fresh'], error: null, watchErrors: [] };
  expect(readableItems(scopedList(recovered, 'east'))).toEqual(['fresh']);
  expect(hubListState(recovered, 'east')).toBe('ready');
});
