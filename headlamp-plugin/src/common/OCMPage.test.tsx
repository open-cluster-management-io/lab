import { act, cleanup, render, screen } from '@testing-library/react';
import { ReactNode, useContext } from 'react';
import { MemoryRouter, Route, useHistory, useParams } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OCMPageConnections, useOCMPageClusters } from '../helpers';
import { i18n } from '../test/i18n';
import OCMPage from './OCMPage';

const { discover, selection, useClustersConf } = vi.hoisted(() => ({
  discover: vi.fn(),
  useClustersConf: vi.fn(),
  selection: { clusters: ['hub'] },
}));

vi.mock('@kinvolk/headlamp-plugin/lib', () => ({
  useTranslation: () => ({ t: i18n.t.bind(i18n) }),

  ApiProxy: { clusterRequest: discover },
  K8s: { useSelectedClusters: () => selection.clusters, useClustersConf },
}));

vi.mock('@kinvolk/headlamp-plugin/lib/components/common', () => ({
  Loader: ({ title }: { title: string }) => <p>{title}</p>,
  SectionBox: ({ children }: { children: ReactNode }) => <section>{children}</section>,
}));

afterEach(() => {
  cleanup();
  useClustersConf.mockReset();
  selection.clusters = ['hub'];
});

describe('OCMPage', () => {
  it('discovers an applied-work-only spoke separately from its hosting cluster', async () => {
    selection.clusters = ['spoke', 'host'];
    discover
      .mockReset()
      .mockImplementation(async (path: string, { cluster }: { cluster: string }) => {
        if (cluster === 'spoke' && path.includes('/work.'))
          return Response.json({ resources: [{ name: 'appliedmanifestworks' }] });
        if (cluster === 'host' && path.includes('/operator.'))
          return Response.json({ resources: [{ name: 'klusterlets' }] });
        throw Object.assign(new Error(), { status: 404 });
      });
    function Connections() {
      const { agents, applied } = useContext(OCMPageConnections);
      return (
        <p>
          {agents?.join(',')} / {applied?.join(',')}
        </p>
      );
    }
    render(
      <MemoryRouter>
        <OCMPage clusterRole="managed" title="Agent">
          <Connections />
        </OCMPage>
      </MemoryRouter>
    );
    expect(await screen.findByText('host / spoke')).toBeTruthy();
  });

  it('scopes each page to its own connections and keeps readable agents when another cluster denies discovery', async () => {
    selection.clusters = ['hub', 'east', 'denied'];
    discover
      .mockReset()
      .mockImplementation(async (path: string, { cluster }: { cluster: string }) => {
        if (cluster === 'denied') throw Object.assign(new Error('Forbidden'), { status: 403 });
        if (cluster === 'hub' && path.includes('/cluster.'))
          return Response.json({ resources: [{ name: 'managedclusters' }] });
        if (cluster === 'east' && path.includes('/operator.'))
          return Response.json({ resources: [{ name: 'klusterlets' }] });
        return Response.json({ resources: [] });
      });
    function ActiveClusters() {
      return <p>{useOCMPageClusters()?.join(',')}</p>;
    }
    const { rerender } = render(
      <MemoryRouter>
        <OCMPage clusterRole="managed" title="Agent">
          <ActiveClusters />
        </OCMPage>
      </MemoryRouter>
    );
    expect(await screen.findByText('east')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('denied');
    rerender(
      <MemoryRouter>
        <OCMPage clusterRole="hub" title="Fleet">
          <ActiveClusters />
        </OCMPage>
      </MemoryRouter>
    );
    expect(await screen.findByText('hub')).toBeTruthy();
  });

  it('distinguishes connections in tables without changing discovery targets on rename', async () => {
    function connection(name: string, provider: string, root: string) {
      return {
        name,
        meta_data: {
          presentation: { displayName: 'edge', fields: { namespace: 'team', provider, root } },
        },
      };
    }
    const config = {
      first: connection('first', 'read-only', 'hub-a'),
      second: connection('second', 'read-only', 'hub-b'),
      third: connection('third', 'admin', 'hub-b'),
    };
    selection.clusters = Object.keys(config);
    useClustersConf.mockReturnValue(config);
    discover
      .mockReset()
      .mockImplementation(async () => Response.json({ resources: [{ name: 'klusterlets' }] }));
    function Rows() {
      const { clusterColumn, clusters } = useContext(OCMPageConnections);
      if (clusterColumn === 'cluster') return null;
      return (
        <>
          {clusters.map(cluster => (
            <p key={cluster}>{clusterColumn.getValue({ cluster })}</p>
          ))}
        </>
      );
    }
    const view = () => (
      <MemoryRouter>
        <OCMPage clusterRole="managed" title="Agent">
          <Rows />
        </OCMPage>
      </MemoryRouter>
    );
    const { rerender } = render(view());
    expect(await screen.findByText('edge · team · read-only · hub-a')).toBeTruthy();
    expect(screen.getByText('edge · team · read-only · hub-b')).toBeTruthy();
    expect(screen.getByText('edge · team · admin')).toBeTruthy();
    expect(new Set(discover.mock.calls.map(([, options]) => options.cluster))).toEqual(
      new Set(selection.clusters)
    );
    discover.mockClear();
    useClustersConf.mockReturnValue({
      ...config,
      third: {
        ...config.third,
        meta_data: {
          ...config.third.meta_data,
          extensions: { headlamp_info: { customName: 'West' } },
        },
      },
    });
    rerender(view());
    expect(screen.getByText('West')).toBeTruthy();
    expect(discover).not.toHaveBeenCalled();
  });

  it('retries failed discovery on another resource of the same cluster', async () => {
    discover.mockReset().mockRejectedValue(new Error('Discovery unavailable'));
    let history: ReturnType<typeof useHistory>;

    function ClusterDetail() {
      history = useHistory();
      const { name } = useParams<{ name: string }>();
      return (
        <OCMPage clusterRole="hub" title="Managed Cluster">
          {name}
        </OCMPage>
      );
    }

    render(
      <MemoryRouter initialEntries={['/c/hub/ocm/clusters/east']}>
        <Route path="/c/:cluster/ocm/clusters/:name" component={ClusterDetail} />
      </MemoryRouter>
    );

    expect((await screen.findByRole('alert')).textContent).toContain('Discovery unavailable');
    discover.mockImplementation(async () =>
      Response.json({ resources: [{ name: 'managedclusters' }] })
    );
    act(() => history.push('/c/hub/ocm/clusters/west'));

    expect(await screen.findByText('west')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();

    discover.mockClear();
    act(() => history.push('/c/hub/ocm/clusters/north'));
    expect(screen.getByText('north')).toBeTruthy();
    expect(discover).not.toHaveBeenCalled();
  });
});

it('discovers a FleetConfig controller even when neither hub nor agent APIs are local', async () => {
  selection.clusters = ['control', 'unrelated'];
  discover.mockImplementation(async (path: string, { cluster }: { cluster: string }) =>
    Response.json({
      resources: cluster === 'control' && path.includes('/fleetconfig.') ? [{ name: 'hubs' }] : [],
    })
  );
  function Connections() {
    return <p>{useOCMPageClusters()?.join(',')}</p>;
  }
  render(
    <MemoryRouter>
      <OCMPage clusterRole="fleet" title="FleetConfig">
        <Connections />
      </OCMPage>
    </MemoryRouter>
  );
  expect(await screen.findByText('control')).toBeTruthy();
});
