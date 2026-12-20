import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from '../test/i18n';
import GoToCluster from './GoToCluster';

const { useClustersConf, useProfileList } = vi.hoisted(() => ({
  useClustersConf: vi.fn(),
  useProfileList: vi.fn(),
}));

vi.mock('@kinvolk/headlamp-plugin/lib/components/common', () => ({ Loader: () => null }));
vi.mock('@kinvolk/headlamp-plugin/lib', () => ({
  useTranslation: () => ({ t: i18n.t.bind(i18n) }),

  K8s: {
    useClustersConf,
    cluster: {
      KubeObject: class {
        static useList = useProfileList;
      },
    },
  },
  Router: {
    createRouteURL: (route: string, params: { cluster: string }) => `/c/${params.cluster}/`,
  },
}));

function clusterProfile(namespace = 'inventory', cluster = 'hub', uid = `profile-${namespace}`) {
  return { cluster, metadata: { name: 'edge-1', namespace, uid } };
}

function discoveredCluster(
  name: string,
  profile: ReturnType<typeof clusterProfile>,
  provider = name
) {
  return {
    name,
    meta_data: {
      presentation: {
        displayName: profile.metadata.name,
        fields: { namespace: profile.metadata.namespace, provider, root: profile.cluster },
      },
      discoveryOrigin: {
        cluster: profile.cluster,
        resource: {
          apiVersion: 'multicluster.x-k8s.io/v1alpha1',
          plural: 'clusterprofiles',
          ...profile.metadata,
        },
        entryKey: provider,
      },
    },
  };
}

function setInventory(
  clusters: ReturnType<typeof discoveredCluster>[],
  profiles: ReturnType<typeof clusterProfile>[]
) {
  useClustersConf.mockReturnValue(
    Object.fromEntries(clusters.map(cluster => [cluster.name, cluster]))
  );
  useProfileList.mockReturnValue({ items: profiles });
}

function view() {
  let location = '';
  render(
    <MemoryRouter initialEntries={['/c/hub/ocm/clusters/edge-1']}>
      <GoToCluster hub="hub" spokeName="edge-1" />
      <Route
        path="*"
        render={({ location: current }) => {
          location = current.pathname;
          return null;
        }}
      />
    </MemoryRouter>
  );
  return () => location;
}

beforeEach(() => {
  useClustersConf.mockReset().mockReturnValue({});
  useProfileList.mockReset().mockReturnValue({ items: [] });
});

afterEach(cleanup);

describe('Go to cluster', () => {
  it.each([
    { error: { status: 403 } },
    { error: null, watchErrors: [{ cluster: 'hub', message: 'Disconnected' }] },
  ])('withholds a cached connection when the hub can no longer verify its profile', failure => {
    const profile = clusterProfile();
    setInventory([discoveredCluster('edge-reader', profile)], [profile]);
    useProfileList.mockReturnValue({ items: [profile], ...failure });
    view();
    expect(screen.queryByRole('button')).toBeNull();
  });
  it('opens a discovered spoke outside the current hub view', () => {
    const profile = clusterProfile();
    const otherProfile = {
      ...profile,
      metadata: { ...profile.metadata, name: 'edge-2', uid: 'profile-edge-2' },
    };
    setInventory(
      [discoveredCluster('edge-2-id', otherProfile), discoveredCluster('edge-1-id', profile)],
      [profile]
    );
    const location = view();

    expect(useProfileList).toHaveBeenLastCalledWith(
      expect.objectContaining({
        requests: [{ cluster: 'hub', namespaces: ['inventory'] }],
        labelSelector:
          'x-k8s.io/cluster-manager=open-cluster-management,open-cluster-management.io/cluster-name=edge-1',
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Go to cluster' }));
    expect(location()).toBe('/c/edge-1-id/');
  });

  it('ignores clusters discovered on another hub and profiles recreated under the same name', () => {
    const profile = clusterProfile();
    const oldProfile = clusterProfile('inventory', 'hub', 'old-profile');
    const otherHubProfile = clusterProfile('other-inventory', 'another-hub', profile.metadata.uid);
    setInventory(
      [
        discoveredCluster('on-another-hub', otherHubProfile),
        discoveredCluster('old-spoke', oldProfile),
      ],
      [profile]
    );
    view();

    expect(useProfileList).toHaveBeenLastCalledWith(
      expect.objectContaining({ requests: [{ cluster: 'hub', namespaces: ['inventory'] }] })
    );
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps the Headlamp route on the connection key after a display name change', () => {
    const profile = clusterProfile();
    const connection = discoveredCluster('cluster-inventory-edge-1--91e8', profile, 'reader');
    connection.meta_data.presentation.displayName = 'West coast';
    setInventory([connection], [profile]);
    const location = view();
    fireEvent.click(screen.getByRole('button', { name: 'Go to cluster' }));
    expect(location()).toBe('/c/cluster-inventory-edge-1--91e8/');
  });

  it('lists every namespace and access provider for the spoke', () => {
    const teamA = clusterProfile('team-a');
    const teamB = clusterProfile('team-b');
    setInventory(
      [
        discoveredCluster('team-b-spoke', teamB, 'default'),
        discoveredCluster('team-a-read-only', teamA, 'read-only'),
        discoveredCluster('team-a-default', teamA, 'default'),
      ],
      [teamA, teamB]
    );
    const location = view();

    expect(useProfileList).toHaveBeenLastCalledWith(
      expect.objectContaining({ requests: [{ cluster: 'hub', namespaces: ['team-a', 'team-b'] }] })
    );
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([
      'Go to cluster',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Go to cluster' }));
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      'team-aAccess provider: default',
      'team-aAccess provider: read-only',
      'team-bAccess provider: default',
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: /team-b/ }));
    expect(location()).toBe('/c/team-b-spoke/');
  });

  it('skips profile reads for static, unresolved and Cluster API connections', () => {
    const capi = discoveredCluster('capi', clusterProfile());
    Object.assign(capi.meta_data.discoveryOrigin.resource, {
      plural: 'clusters',
      apiVersion: 'cluster.x-k8s.io/v1beta2',
    });
    useClustersConf.mockReturnValue({
      'edge-1-id': { name: 'edge-1-id' },
      unresolved: discoveredCluster('unresolved', clusterProfile('inventory', '')),
      capi,
    });
    view();

    expect(useProfileList).toHaveBeenLastCalledWith(expect.objectContaining({ requests: [] }));
    expect(screen.queryByRole('button')).toBeNull();
  });
});
