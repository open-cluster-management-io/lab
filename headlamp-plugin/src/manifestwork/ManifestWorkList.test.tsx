import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { replicaSetLabel } from '../manifestworkreplicaset/owner';
import type { ManifestWorkReplicaSet } from '../resources';
import { i18n } from '../test/i18n';
import ManifestWorkList from './ManifestWorkList';

const { listWorks } = vi.hoisted(() => ({ listWorks: vi.fn() }));
vi.mock('../manifestworkreplicaset/Rollout', () => ({ Rollout: () => null }));
vi.mock('../resources', () => ({ ManifestWork: { useList: listWorks } }));
vi.mock('../common/useSelectedNamespaces', () => ({ useSelectedNamespaces: () => ['fleet'] }));
vi.mock('@kinvolk/headlamp-plugin/lib', () => ({
  useTranslation: () => ({ t: i18n.t.bind(i18n) }),
  Utils: {
    filterResource: (
      item: { metadata: { namespace: string } },
      filter: { namespaces: Set<string> }
    ) => !filter.namespaces.size || filter.namespaces.has(item.metadata.namespace),
  },
}));
type Row = { metadata: { name: string; namespace: string } };
vi.mock('@kinvolk/headlamp-plugin/lib/components/common', () => ({
  Loader: ({ title }: { title: string }) => <p>{title}</p>,
  SectionBox: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  SectionFilterHeader: () => null,
  ResourceListView: ({
    data,
    filterFunction,
  }: {
    data: Row[];
    filterFunction?: (resource: { jsonData: Row }) => boolean;
  }) => (
    <>
      {data
        .filter(row =>
          filterFunction ? filterFunction({ jsonData: row }) : row.metadata.namespace === 'fleet'
        )
        .map(row => (
          <p key={row.metadata.name}>{row.metadata.name}</p>
        ))}
    </>
  ),
}));
afterEach(cleanup);

it('loads an owner’s ManifestWorks across target namespaces even with the owner namespace selected', () => {
  const owner = {
    cluster: 'hub',
    metadata: { name: 'rollout', namespace: 'fleet' },
  } as ManifestWorkReplicaSet;
  listWorks.mockReturnValue({ items: null, error: null, isFetching: true });
  const view = render(<ManifestWorkList replicaSet={owner} />);
  expect(screen.getByText('Loading manifest works…')).toBeTruthy();

  listWorks.mockReturnValue({
    items: ['rollout', 'other'].map(name => ({
      metadata: { name, namespace: 'east', labels: { [replicaSetLabel]: `fleet.${name}` } },
    })),
    error: null,
    isFetching: false,
  });
  view.rerender(<ManifestWorkList replicaSet={owner} />);
  expect(screen.getByText('rollout')).toBeTruthy();
  expect(screen.queryByText('other')).toBeNull();
  expect(listWorks).toHaveBeenLastCalledWith({ clusters: ['hub'], namespace: undefined });
});
