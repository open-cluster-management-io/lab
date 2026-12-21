import { act, cleanup, render, screen, within } from '@testing-library/react';
import { type ReactNode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Klusterlet } from '../resources';
import { i18n } from '../test/i18n';
import ManagedOverview from './ManagedOverview';

const { listKlusterlets, listPods } = vi.hoisted(() => ({
  listKlusterlets: vi.fn(),
  listPods: vi.fn(),
}));

vi.mock('@kinvolk/headlamp-plugin/lib', () => ({
  useTranslation: () => ({ t: i18n.t.bind(i18n) }),

  Utils: {
    filterResource: (
      pod: { metadata: { namespace: string } },
      filter: { namespaces: Set<string> }
    ) => !filter.namespaces.size || filter.namespaces.has(pod.metadata.namespace),
  },
  K8s: {
    cluster: {
      KubeObject: class {
        constructor(public jsonData: { metadata: { name: string } }, public cluster?: string) {}

        get metadata() {
          return this.jsonData.metadata;
        }
      },
    },
    useSelectedClusters: () => ['edge-east', 'edge-west'],
    ResourceClasses: { Pod: { useList: listPods } },
  },
}));

vi.mock('@kinvolk/headlamp-plugin/lib/components/common', () => ({
  StatusLabel: ({ children }: { children: ReactNode }) => <span>{children}</span>,
  ResourceTable: {
    default: ({
      id,
      data,
      filterFunction,
    }: {
      id: string;
      data: { metadata: { name: string; namespace: string } }[];
      filterFunction?: (row: {
        jsonData: { metadata: { name: string; namespace: string } };
      }) => boolean;
    }) => (
      <table aria-label={id}>
        <tbody>
          {data
            .filter(row =>
              filterFunction
                ? filterFunction({ jsonData: row })
                : row.metadata.namespace === 'default'
            )
            .map(row => (
              <tr key={row.metadata.name}>
                <td>{row.metadata.name}</td>
              </tr>
            ))}
        </tbody>
      </table>
    ),
  },
  NameValueTable: ({ rows }: { rows: { name: string; value: ReactNode }[] }) => (
    <dl>
      {rows.map(row => (
        <dd key={row.name}>{row.value}</dd>
      ))}
    </dl>
  ),
  ConditionsTable: ({ resource }: { resource: { metadata: { name: string } } }) => (
    <p>Conditions for {resource.metadata.name}</p>
  ),
  Loader: ({ title }: { title: string }) => <p>{title}</p>,
  SectionBox: ({ children }: { children: ReactNode }) => <section>{children}</section>,
}));

vi.mock('../resources', async importOriginal => {
  const resources = await importOriginal<typeof import('../resources')>();
  return {
    Klusterlet: class extends resources.Klusterlet {
      static useList = listKlusterlets;
    },
    ClusterClaim: { useList: () => ({ items: [], error: null }) },
    AppliedManifestWork: { useList: () => ({ items: [], error: null }) },
  };
});

const assignedNamespaces: Record<string, string> = {
  'edge-east': 'east-agents',
  'edge-west': 'west-agents',
};

function klusterlet(name: string, namespace: string, mode = 'Default', cluster = name) {
  return new Klusterlet(
    { metadata: { name }, spec: { namespace, deployOption: { mode } } },
    cluster
  );
}

beforeEach(() => {
  listKlusterlets.mockReset().mockImplementation((options?: { cluster: string }) => ({
    items: options?.cluster
      ? [
          klusterlet(
            options.cluster,
            assignedNamespaces[options.cluster],
            options.cluster === 'edge-west' ? 'Singleton' : 'Default'
          ),
        ]
      : [],
    error: null,
  }));
  listPods.mockReset().mockImplementation(({ cluster, namespace }) =>
    namespace.length === 1 && assignedNamespaces[cluster] === namespace[0]
      ? {
          items: [{ metadata: { name: `${cluster}-agent`, namespace: namespace[0] } }],
          error: null,
        }
      : { items: [], error: { status: 403, message: 'Forbidden' } }
  );
});

afterEach(cleanup);

it('renders the configuration and conditions for every Klusterlet', () => {
  const klusterlets = [
    klusterlet('klusterlet', 'east-agents', 'Hosted', 'edge-east'),
    klusterlet('hosted-singleton', 'east-agents', 'SingletonHosted', 'edge-east'),
    klusterlet('klusterlet', 'west-agents', 'Default', 'edge-west'),
  ];
  Object.assign(klusterlets[1].jsonData.spec, {
    clusterName: 'hosted-west',
    deployOption: {
      mode: 'SingletonHosted',
      hosted: { managementClusterName: 'infra-west' },
      reportHostingCluster: 'Enable',
    },
    registrationConfiguration: {
      featureGates: [{ feature: 'ClusterClaim', mode: 'Enable' }],
      clusterClaimConfiguration: {
        maxCustomClusterClaims: 0,
        reservedClusterClaimSuffixes: ['site.example'],
      },
    },
    workConfiguration: { featureGates: [{ feature: 'ManifestWorkReplicaSet', mode: 'Disable' }] },
  });
  listKlusterlets.mockImplementation((options?: { cluster: string }) => ({
    items: options?.cluster
      ? klusterlets.filter(klusterlet => klusterlet.cluster === options.cluster)
      : klusterlets,
    error: null,
  }));
  listPods.mockReturnValue({ items: [], error: null });

  render(<ManagedOverview />);

  expect(screen.getByRole('heading', { name: 'edge-east / klusterlet' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'edge-east / hosted-singleton' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'edge-west / klusterlet' })).toBeTruthy();
  expect(screen.getByText('SingletonHosted')).toBeTruthy();
  for (const text of [
    'infra-west',
    'hosted-west',
    'ClusterClaim · Enable',
    'ManifestWorkReplicaSet · Disable',
    'site.example',
    '0',
  ])
    expect(screen.getByText(text)).toBeTruthy();
  expect(screen.getByText('west-agents')).toBeTruthy();
  expect(screen.getAllByText('Conditions for klusterlet')).toHaveLength(2);
  expect(screen.getByText('Conditions for hosted-singleton')).toBeTruthy();
});

describe('Agent Pods', () => {
  it('shows each cluster’s agent Pods even when Headlamp filters another namespace', () => {
    render(<ManagedOverview />);

    expect(listPods.mock.calls).toEqual([
      [{ cluster: 'edge-east', namespace: ['east-agents'] }],
      [{ cluster: 'edge-west', namespace: ['west-agents'] }],
    ]);
    const table = screen.getByRole('table', { name: 'ocm-agent-pods' });
    expect(within(table).getByText('edge-east-agent')).toBeTruthy();
    expect(within(table).getByText('edge-west-agent')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps Pods from a healthy cluster when the other cluster loses authentication', () => {
    listPods.mockImplementation(({ cluster }: { cluster: string }) => ({
      items: [{ metadata: { name: cluster + '-agent', namespace: assignedNamespaces[cluster] } }],
      error: cluster === 'edge-west' ? { status: 401, message: 'Unauthorized' } : null,
    }));

    render(<ManagedOverview />);

    const table = screen.getByRole('table', { name: 'ocm-agent-pods' });
    expect(within(table).getByText('edge-east-agent')).toBeTruthy();
    expect(within(table).queryByText('edge-west-agent')).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe('Sign in to read agent pods on edge-west.');
  });

  it('uses each hosted klusterlet name as a namespace on its hosting cluster', () => {
    listKlusterlets.mockImplementation((options?: { cluster: string }) => ({
      items:
        options?.cluster === 'edge-east'
          ? [
              klusterlet('hosted-work', 'open-cluster-management-work', 'Hosted'),
              klusterlet(
                'hosted-singleton',
                'open-cluster-management-singleton',
                'SingletonHosted'
              ),
            ]
          : [],
      error: null,
    }));
    listPods.mockImplementation(
      ({ cluster, namespace }: { cluster: string; namespace: string[] }) => ({
        items:
          cluster === 'edge-east'
            ? namespace.map(name => ({ metadata: { name: `${name}-agent`, namespace: name } }))
            : [],
        error: null,
      })
    );

    render(<ManagedOverview />);

    expect(listPods).toHaveBeenCalledWith({
      cluster: 'edge-east',
      namespace: ['hosted-work', 'hosted-singleton'],
    });
    expect(listPods).toHaveBeenCalledTimes(2);
    const table = screen.getByRole('table', { name: 'ocm-agent-pods' });
    expect(within(table).getByText('hosted-work-agent')).toBeTruthy();
    expect(within(table).getByText('hosted-singleton-agent')).toBeTruthy();
  });

  it('waits for each cluster’s klusterlet result before using the default namespace', () => {
    type Result = { items: Klusterlet[] | null; error: null; isFetching: boolean };
    let updateWest: (result: Result) => void;
    listKlusterlets.mockImplementation(function useTestKlusterlets(options?: { cluster: string }) {
      const [result, setResult] = useState<Result>({ items: null, error: null, isFetching: true });
      if (options?.cluster === 'edge-west') {
        updateWest = setResult;
        return result;
      }
      return { items: options ? [klusterlet('edge-east', 'east-agents')] : [], error: null };
    });
    render(<ManagedOverview />);

    expect(listPods).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Finding the agent namespace…')).toBeTruthy();
    expect(screen.getByText('edge-east-agent')).toBeTruthy();

    act(() => updateWest({ items: [], error: null, isFetching: true }));
    expect(listPods.mock.calls.every(([options]) => options.cluster === 'edge-east')).toBe(true);
    expect(screen.getByText('Finding the agent namespace…')).toBeTruthy();

    act(() => updateWest({ items: [], error: null, isFetching: false }));
    expect(listPods).toHaveBeenLastCalledWith({
      cluster: 'edge-west',
      namespace: ['open-cluster-management-agent'],
    });
  });

  it('shows the klusterlet lookup error without guessing the agent namespace', () => {
    listKlusterlets.mockImplementation((options?: { cluster: string }) => {
      if (options?.cluster === 'edge-west') {
        return { items: [], error: { status: 403, message: 'Forbidden' } };
      }
      return {
        items: options?.cluster ? [klusterlet('edge-east', 'east-agents')] : [],
        error: null,
      };
    });

    render(<ManagedOverview />);

    expect(listPods.mock.calls).toEqual([[{ cluster: 'edge-east', namespace: ['east-agents'] }]]);
    expect(screen.getByText('edge-east-agent')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe(
      'You do not have permission to read the klusterlet on edge-west.'
    );
  });

  it('shows a warning and keeps Pods from the last known agent namespace on a lookup error', () => {
    listKlusterlets.mockImplementation((options?: { cluster: string }) => {
      if (options?.cluster === 'edge-east') {
        return {
          items: [klusterlet('edge-east', 'east-agents')],
          error: { status: 503, message: 'Service Unavailable' },
        };
      }
      return {
        items: options?.cluster ? [klusterlet('edge-west', 'west-agents')] : [],
        error: null,
      };
    });

    render(<ManagedOverview />);

    expect(screen.getByText('edge-east-agent')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain(
      'Updates for agent namespace information on edge-east were interrupted.'
    );
  });
});

it('shows ordered bootstrap references only as configured when the multiple hubs gate is disabled', () => {
  const agent = klusterlet('east', 'agents', 'Default', 'edge-east');
  const registration = {
    bootstrapKubeConfigs: {
      type: 'LocalSecrets',
      localSecretsConfig: {
        kubeConfigSecrets: [{ name: 'primary-hub' }, { name: 'backup-hub' }],
        hubConnectionTimeoutSeconds: 240,
      },
    },
    featureGates: [{ feature: 'MultipleHubs', mode: 'Disable' }],
  };
  agent.jsonData.spec.registrationConfiguration = registration;
  listKlusterlets.mockReturnValue({ items: [agent], error: null });
  listPods.mockReturnValue({ items: [], error: null });
  const view = render(<ManagedOverview />);
  expect(screen.getByText(/configured order is inactive/)).toBeTruthy();
  expect(screen.getAllByRole('listitem').map(r => r.textContent)).toEqual([
    'primary-hub',
    'backup-hub',
  ]);
  registration.featureGates[0].mode = 'Enable';
  view.rerender(<ManagedOverview />);
  expect(screen.queryByText(/configured order is inactive/)).toBeNull();
  expect(screen.getByText(/240s/)).toBeTruthy();
});
