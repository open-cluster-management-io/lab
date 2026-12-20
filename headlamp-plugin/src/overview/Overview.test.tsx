import { cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../test/i18n';
import Overview from './Overview';

const { listClusters, listManagers } = vi.hoisted(() => ({
  listClusters: vi.fn(),
  listManagers: vi.fn().mockReturnValue({ items: [], error: null }),
}));

vi.mock('../resources', () => ({
  ManagedCluster: { useList: listClusters },
  ClusterManager: { useList: listManagers },
}));

vi.mock('../addons/AddOnList', () => ({ default: () => null }));
vi.mock('../clusters/ClusterTable', () => ({ ClusterTable: () => null }));
vi.mock('../manifestwork/ManifestWorkList', () => ({ default: () => null }));
vi.mock('../placements/PlacementList', () => ({ default: () => null }));
vi.mock('@kinvolk/headlamp-plugin/lib', () => ({
  useTranslation: () => ({ t: i18n.t.bind(i18n) }),
}));

vi.mock('@kinvolk/headlamp-plugin/lib/components/common', () => ({
  StatusLabel: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  SectionBox: ({ title, children }: { title: string; children: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
  SimpleTable: ({ data }: { data: { feature: string }[] }) => (
    <>
      {data.map(gate => (
        <p key={gate.feature}>{gate.feature}</p>
      ))}
    </>
  ),
  TileChart: ({ title, label }: { title: string; label: string }) => <p>{`${title} ${label}`}</p>,
}));

afterEach(cleanup);

describe('Fleet Overview', () => {
  const cluster = { jsonData: { status: { conditions: [] } } };

  it('keeps feature gates from a readable hub when a second hub requires sign-in', () => {
    listClusters.mockReturnValue({ items: [], error: null });
    const signedOut = { cluster: 'hub-b', status: 401, message: 'Unauthorized' };
    listManagers.mockReturnValueOnce({
      items: [
        {
          cluster: 'hub-a',
          featureGates: [{ component: 'registration', feature: 'ReadableGate', mode: 'Enable' }],
        },
        {
          cluster: 'hub-b',
          featureGates: [{ component: 'registration', feature: 'StaleGate', mode: 'Enable' }],
        },
      ],
      clusterResults: { 'hub-a': { isSuccess: true } },
      error: signedOut,
      errors: [signedOut],
    });
    render(<Overview />);

    expect(screen.getByText('ReadableGate')).toBeTruthy();
    expect(screen.queryByText('StaleGate')).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('labels totals as incomplete while another hub is loading', () => {
    listClusters.mockReturnValue({ items: [cluster], error: null, isLoading: true });
    render(<Overview />);
    expect(screen.getByText('Availability 0 / 1')).toBeTruthy();
    expect(screen.getByText('Results are incomplete.')).toBeTruthy();
  });

  it.each([
    { items: [], error: null, isFetching: true },
    { items: [], error: { status: 403 }, isFetching: false },
    { items: [cluster], error: { status: 401 }, isFetching: false },
  ])('hides tiles if the fleet size is unknown or sign-in is required (%#)', result => {
    listClusters.mockReturnValue(result);
    render(<Overview />);

    expect(screen.queryByRole('heading', { name: 'Fleet Overview' })).toBeNull();
  });

  it.each([
    { items: [], error: null, count: '0' },
    { items: [cluster], error: { status: 403 }, count: '1' },
  ])('renders tiles for completed or readable results (%#)', ({ items, error, count }) => {
    listClusters.mockReturnValue({ items, error, isFetching: false });
    render(<Overview />);

    expect(screen.getByText(`Availability 0 / ${count}`)).toBeTruthy();
  });
});
