import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../test/i18n';
import AddOnDetail from './AddOnDetail';
import AddOnList from './AddOnList';

const { listDefinitions, listInstallations } = vi.hoisted(() => ({
  listDefinitions: vi.fn(),
  listInstallations: vi.fn(),
}));

vi.mock('@kinvolk/headlamp-plugin/lib', () => ({
  useTranslation: () => ({ t: i18n.t.bind(i18n) }),
}));
vi.mock('react-router-dom', () => ({ useParams: () => ({ name: 'cluster-proxy' }) }));

vi.mock('../resources', () => {
  const addon = {
    cluster: 'hub',
    metadata: { name: 'cluster-proxy' },
    displayName: 'Cluster Proxy',
    jsonData: { metadata: { name: 'cluster-proxy' } },
  };
  return {
    ClusterManagementAddOn: {
      useList: listDefinitions,
      useGet: () => [addon, null],
    },
    ManagedClusterAddOn: { useList: listInstallations },
  };
});

vi.mock('@kinvolk/headlamp-plugin/lib/components/common', () => ({
  StatusLabel: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  ConditionsTable: ({ resource }: { resource: { metadata: { name: string } } }) => (
    <p>Conditions for {resource.metadata.name}</p>
  ),
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  Loader: () => null,
  DetailsGrid: ({
    extraInfo,
    extraSections,
  }: {
    extraSections: { id: string; section: ReactNode }[];
    extraInfo: { name: string; value: ReactNode }[];
  }) => (
    <>
      <p>{extraInfo.find(row => row.name === 'Clusters')?.value}</p>
      {extraSections.map(({ id, section }) => (
        <section key={id}>{section}</section>
      ))}
    </>
  ),
  SectionBox: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  ResourceListView: ({
    data,
    columns,
  }: {
    data: { cluster: string }[];
    columns: { label: string; getValue: (row: unknown) => ReactNode }[];
  }) => (
    <>
      {data.map(row => (
        <p key={row.cluster}>{columns.find(c => c.label === 'Clusters')?.getValue(row)}</p>
      ))}
    </>
  ),
  ResourceTable: {
    default: ({ data }: { data: { metadata: { namespace: string } }[] }) => (
      <p>{data.map(row => row.metadata.namespace).join(', ')}</p>
    ),
  },
}));

function definition(cluster: string) {
  return { cluster, metadata: { name: 'cluster-proxy' }, displayName: 'Cluster Proxy' };
}

beforeEach(() => {
  listDefinitions.mockReturnValue({ items: [definition('hub')], error: null });
});
afterEach(cleanup);

describe('Add-on views', () => {
  it.each([
    { View: AddOnList, empty: '0 / 0 available' },
    { View: AddOnDetail, empty: '0' },
  ])('waits for installations in $View.name', ({ View, empty }) => {
    listInstallations.mockReturnValue({ items: [], error: null, isFetching: true });
    const view = render(<View />);

    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(screen.queryByText(empty)).toBeNull();

    listInstallations.mockReturnValue({ items: [], error: null, isFetching: false });
    view.rerender(<View />);

    expect(screen.getByText(empty)).toBeTruthy();
  });

  it('keeps the installation count of a readable hub while other hubs are denied or pending', () => {
    listDefinitions.mockReturnValue({
      items: ['hub-a', 'hub-b', 'hub-c'].map(definition),
      error: null,
    });
    const denied = { status: 403, cluster: 'hub-b', message: 'Forbidden' };
    const result = {
      items: [
        {
          cluster: 'hub-a',
          metadata: { name: 'cluster-proxy' },
          jsonData: { status: { conditions: [{ type: 'Available', status: 'True' }] } },
        },
      ],
      error: denied,
      errors: [denied],
      clusterResults: { 'hub-a': { isSuccess: true }, 'hub-c': { isSuccess: false } },
      isFetching: true,
    };
    listInstallations.mockReturnValue(result);
    const view = render(<AddOnList />);

    expect(screen.getByText('1 / 1 available')).toBeTruthy();
    expect(screen.getByText('Unavailable')).toBeTruthy();
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(screen.queryByText('0 / 0 available')).toBeNull();

    listInstallations.mockReturnValue({
      ...result,
      clusterResults: { ...result.clusterResults, 'hub-c': { isSuccess: true } },
      isFetching: false,
    });
    view.rerender(<AddOnList />);

    expect(screen.getByText('0 / 0 available')).toBeTruthy();
    expect(screen.queryByText('Loading…')).toBeNull();
  });

  it('keeps conditions for readable installations on a partial 404 and hides them on 401', () => {
    const installation = {
      metadata: { name: 'cluster-proxy', namespace: 'edge-east' },
      jsonData: { metadata: { name: 'installation on edge-east' } },
    };
    listInstallations.mockReturnValue({
      items: [installation],
      error: { status: 404, message: 'One namespace could not be found.' },
    });
    const view = render(<AddOnDetail />);

    expect(screen.getByText('Conditions for installation on edge-east')).toBeTruthy();

    listInstallations.mockReturnValue({
      items: [installation],
      error: { status: 401, message: 'Unauthorized' },
    });
    view.rerender(<AddOnDetail />);

    expect(screen.queryByText('Conditions for installation on edge-east')).toBeNull();
    expect(screen.getByText('Conditions for cluster-proxy')).toBeTruthy();
  });
});
