import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { InstallImpact } from '../addons/InstallImpact';
import { ClusterDeletion } from '../clusters/ClusterDeletion';
import ClusterSets from '../clusters/ClusterSets';
import { YamlDiff } from '../common/ChangePreview';
import { SpecEditor } from '../common/SpecEditor';
import { Drift } from '../managed/Drift';
import { Timeline } from '../managed/Timeline';
import ManifestWorkDetail from '../manifestwork/ManifestWorkDetail';
import { WorkSettings } from '../manifestwork/WorkSettings';
import { ClusterImpact, PlacementTargetChanges } from '../placements/ClusterImpact';
import PlacementDetail from '../placements/PlacementDetail';
import { prioritizers } from '../placements/PlacementScores';
import { Simulation } from '../placements/Simulation';
import { Governance, Remediation } from '../policies/Governance';
import { PolicyDetail } from '../policies/Policies';
import PolicyPaths from '../policies/PolicyPaths';
import type {
  AppliedManifestWork,
  ClusterManagementAddOn,
  ManagedCluster,
  ManagedClusterAddOn,
  ManifestWork,
  Placement,
  PolicySet,
} from '../resources';
import { Policy } from '../resources';
import { i18n } from './i18n';

const api = vi.hoisted(() => ({
  managers: vi.fn(),
  request: vi.fn(),
  sets: vi.fn(),
  bindings: vi.fn(),
  members: vi.fn(),
  placement: vi.fn(),
  placements: vi.fn(),
  definitions: vi.fn(),
  installations: vi.fn(),
  decisions: vi.fn(),
  scores: vi.fn(),
  policy: vi.fn(),
  copies: vi.fn(),
  work: vi.fn(),
  role: vi.fn(),
  gateway: vi.fn(),
  replicaSets: vi.fn(),
}));
vi.mock('../resources', () => ({
  ClusterManager: { useList: () => api.managers() ?? { items: [] } },
  ManagedClusterSet: { useList: api.sets },
  ManagedClusterSetBinding: { useList: api.bindings },
  ManagedCluster: { useList: api.members },
  Placement: {
    apiVersion: 'cluster.open-cluster-management.io/v1beta1',
    kind: 'Placement',
    useList: () => api.placements() ?? { items: [{ metadata: { name: 'demo' }, jsonData: {} }] },
    useGet: api.placement,
  },
  PolicySet: { useList: () => ({ items: [] }) },
  ClusterManagementAddOn: { useList: api.definitions },
  ManagedClusterAddOn: { useList: api.installations },
  PolicyAutomation: { useList: () => ({ items: [], error: null }) },
  PlacementBinding: { useList: api.bindings },
  PlacementDecision: { useList: api.decisions },
  AddOnPlacementScore: {
    useList: api.scores,
    apiName: 'addonplacementscores',
    apiGroupName: 'cluster.open-cluster-management.io',
  },
  Policy: { useGet: api.policy, useList: api.copies },
  ManifestWork: { useGet: api.work, useList: () => ({ items: [] }) },
  ManifestWorkReplicaSet: {
    kind: 'ManifestWorkReplicaSet',
    useList: () => api.replicaSets() ?? { items: [] },
  },
}));
vi.mock('../common/useSelectedNamespaces', () => ({ useSelectedNamespaces: () => ['fleet'] }));
vi.mock('react-router-dom', () => ({ useParams: () => ({ namespace: 'fleet', name: 'app' }) }));
vi.mock('../manifestwork/ManifestsSection', () => ({ default: () => null }));
vi.mock('@kinvolk/headlamp-plugin/lib', () => ({
  ApiProxy: { clusterRequest: api.request },
  useTranslation: () => ({ t: i18n.t.bind(i18n) }),
  Router: { createRouteURL: () => '' },
  K8s: {
    ResourceClasses: {
      Gateway: class {
        static kind = 'Gateway';
        static apiVersion = ['gateway.networking.k8s.io/v1', 'gateway.networking.k8s.io/v1beta1'];
        static apiName = 'gateways';
        static _internalApiEndpoint = this.apiVersion;
        static useGet() {
          return api.gateway(this._internalApiEndpoint ?? this.apiVersion);
        }
      },
      ClusterRole: {
        kind: 'ClusterRole',
        apiVersion: 'rbac.authorization.k8s.io/v1',
        apiName: 'clusterroles',
        useGet: api.role,
      },
    },
    cluster: { getAllowedNamespaces: () => [] },
    labelSelectorToQuery: (selector: object) => JSON.stringify(selector),
  },
}));
vi.mock('@kinvolk/headlamp-plugin/lib/components/common', () => {
  type Column = {
    render?: (row: object) => ReactNode;
    getter?: (row: object) => ReactNode;
    getValue?: (row: object) => ReactNode;
    datum?: string;
  };
  function Table({ data, columns }: { data: Record<string, ReactNode>[]; columns: Column[] }) {
    return (
      <table>
        <tbody>
          {data.map((row, i) => (
            <tr key={i}>
              {columns.map((col, j) => (
                <td key={j}>
                  {col.datum ? row[col.datum] : (col.render ?? col.getter ?? col.getValue)?.(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  const Wrapper = ({ children }: { children: ReactNode }) => <span>{children}</span>;
  return {
    SectionBox: Wrapper,
    SectionFilterHeader: () => null,
    Link: Wrapper,
    StatusLabel: Wrapper,
    SimpleTable: Table,
    ResourceListView: Table,
    ConditionsTable: () => null,
    DetailsGrid: ({
      actions,
      extraSections,
    }: {
      actions?: ReactNode;
      extraSections: { id: string; section: ReactNode }[];
    }) => (
      <>
        {actions}
        {extraSections.map(({ id, section }) => (
          <section key={id}>{section}</section>
        ))}
      </>
    ),
  };
});
afterEach(() => {
  cleanup();
  api.managers.mockReset();
  api.replicaSets.mockReset();
  api.request.mockReset();
});

const rowOf = (text: string | RegExp) => within(screen.getByText(text).closest('tr')!);

it('shows feedback for each resource selected by a wildcard work configuration', () => {
  const spec = {
    manifestConfigs: [
      { resourceIdentifier: { resource: 'configmaps', name: 'store-*', namespace: '*' } },
    ],
  };
  const manifests = ['east', 'west'].map(namespace => ({
    resourceMeta: { resource: 'configmaps', namespace, name: 'store-theme' },
    statusFeedback: { values: [{ name: namespace + '-color' }] },
  }));
  render(
    <WorkSettings spec={spec} work={{ metadata: {}, status: { resourceStatus: { manifests } } }} />
  );
  expect(screen.getByText('east-color · Reported')).toBeTruthy();
  expect(screen.getByText('west-color · Reported')).toBeTruthy();
});

it('reads a colon-delimited role through the built-in Headlamp resource when comparing live fields', () => {
  const name = 'system:ocm:readPods';
  const group = 'rbac.authorization.k8s.io';
  const manifest = {
    kind: 'ClusterRole',
    apiVersion: group + '/v1',
    metadata: { name },
    rules: [],
  };
  api.role.mockReturnValue([{ metadata: { uid: 'role' }, jsonData: manifest }, null]);
  const applied = {
    cluster: 'east',
    metadata: { uid: 'applied' },
    appliedResources: [{ group, version: 'v1', resource: 'clusterroles', name, uid: 'role' }],
  } as unknown as AppliedManifestWork;
  const work = { manifests: [manifest], jsonData: {} } as unknown as ManifestWork;
  render(<Drift work={work} applied={applied} />);
  expect(api.role).toHaveBeenCalledWith(name, undefined, { cluster: 'east' });
  expect(screen.getByText('Declared fields match')).toBeTruthy();
});

it('compares a Gateway in the version declared by the work when the spoke serves several versions', () => {
  const group = 'gateway.networking.k8s.io';
  const metadata = { name: 'web', namespace: 'retail' };
  const manifest = {
    kind: 'Gateway',
    apiVersion: group + '/v1beta1',
    metadata,
    spec: { gatewayClassName: 'store' },
  };
  api.gateway.mockImplementation(version => [
    {
      metadata: { uid: 'live' },
      jsonData: version === manifest.apiVersion ? manifest : { ...manifest, spec: {} },
    },
    null,
  ]);
  const applied = {
    cluster: 'east',
    metadata: { uid: 'applied' },
    appliedResources: [
      { group, version: 'v1beta1', resource: 'gateways', ...metadata, uid: 'live' },
    ],
  } as unknown as AppliedManifestWork;
  const work = { manifests: [manifest], jsonData: {} } as unknown as ManifestWork;
  render(<Drift work={work} applied={applied} />);
  expect(screen.getByText('Declared fields match')).toBeTruthy();
});

it('shows the blocked init container before PodInitializing and keeps future deadlines out of observed steps', () => {
  const pod = {
    kind: 'Pod',
    cluster: 'east',
    metadata: {
      name: 'shop',
      creationTimestamp: new Date(Date.now() + 60000).toISOString(),
      deletionTimestamp: '2099-01-01T00:00:00Z',
    },
    jsonData: {
      status: {
        initContainerStatuses: [{ state: { waiting: { reason: 'ImagePullBackOff' } } }],
        containerStatuses: [{ state: { waiting: { reason: 'PodInitializing' } } }],
      },
    },
  };
  render(<Timeline items={[pod] as unknown as Parameters<typeof Timeline>[0]['items']} />);
  expect(screen.getByText(/Waiting for.*ImagePullBackOff/)).toBeTruthy();
  expect(screen.getByText(/Last observed step.*Created/)).toBeTruthy();
  expect(screen.getByText('Deletion deadline')).toBeTruthy();
});

it('requires fresh consent when unknown add-on impact resolves to removing every installation', () => {
  const item = {
    ...resource('hub', 'health'),
    kind: 'ClusterManagementAddOn',
  } as unknown as ClusterManagementAddOn;
  const installation = {
    metadata: { namespace: 'east' },
    jsonData: {},
  } as ManagedClusterAddOn;
  const editor = () => (
    <SpecEditor
      item={item}
      preview={(after, reportRemoval) => (
        <InstallImpact
          before={{}}
          after={after}
          hub="hub"
          reportRemoval={reportRemoval}
          installations={{ items: [installation], error: null }}
        />
      )}
    />
  );
  api.placements.mockReturnValue({
    items: [
      {
        cluster: 'hub',
        metadata: { name: 'demo', namespace: 'fleet' },
        jsonData: { status: { numberOfSelectedClusters: 0 } },
      },
    ],
  });
  api.decisions.mockReturnValue({ items: null, isFetching: true });
  const view = render(editor());
  fireEvent.click(screen.getByRole('button', { name: 'Edit Spec' }));
  fireEvent.change(screen.getByRole('textbox', { name: /spec \(YAML\)/ }), {
    target: {
      value: 'installStrategy: {type: Placements, placements: [{name: demo, namespace: fleet}]}',
    },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Review Changes' }));
  const confirm = screen.getByRole('button', { name: 'Confirm Update' }) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(confirm.disabled).toBe(false);
  api.decisions.mockReturnValue({ items: [] });
  view.rerender(editor());
  expect(screen.getByText(/All visible installations.*east/)).toBeTruthy();
  expect(confirm.disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  expect(confirm.disabled).toBe(false);
  api.decisions.mockReturnValue({ items: [], error: { status: 403 } });
  view.rerender(editor());
  expect(confirm.disabled).toBe(true);
  expect(api.request).not.toHaveBeenCalled();
  api.placements.mockReset();
});

it('switches remediation without resubmitting the policy templates', async () => {
  const metadata = { name: 'audit', namespace: 'fleet', uid: 'policy-id', resourceVersion: '7' };
  const spec = { remediationAction: 'inform', 'policy-templates': [{ objectDefinition: {} }] };
  const item = {
    cluster: 'hub',
    kind: 'Policy',
    metadata,
    jsonData: { metadata, spec },
    _class: () => ({
      apiName: 'policies',
      apiVersion: 'policy.open-cluster-management.io/v1',
      isNamespaced: true,
    }),
  } as unknown as Policy;
  api.bindings.mockReturnValue({ items: [] });
  api.decisions.mockReturnValue({ items: [] });
  api.copies.mockReturnValue({ items: [] });
  api.request.mockResolvedValueOnce({ metadata, spec: { ...spec, remediationAction: 'enforce' } });
  render(<Remediation item={item} disabled={false} />);
  fireEvent.click(screen.getByRole('button', { name: 'Switch to enforce' }));
  fireEvent.click(screen.getByRole('button', { name: 'Server-side dry run' }));
  await screen.findByText(/Server validation passed/);
  const [, { body }] = api.request.mock.calls[0];
  expect(JSON.parse(body).filter(op => op.op !== 'test')).toEqual([
    { op: 'add', path: '/spec/remediationAction', value: 'enforce' },
  ]);
});

it('allows direct edits only for standalone ManifestWorks', () => {
  const work = { ...resource('hub', 'example'), manifestCount: 0 };
  api.work.mockReturnValue([work]);
  const view = render(<ManifestWorkDetail />);
  expect(screen.getByRole('button', { name: 'Edit Spec' })).toBeTruthy();
  for (const owner of [
    {
      annotations: {
        'apps.open-cluster-management.io/hub-application-name': 'sample',
        'apps.open-cluster-management.io/hub-application-namespace': 'argocd',
      },
    },
    { labels: { 'open-cluster-management.io/addon-name': 'cluster-proxy' } },
    { ownerReferences: [{ controller: true }] },
    {
      annotations: { 'work.open-cluster-management.io/manifestworkreplicaset-owner': 'fleet/app' },
    },
  ]) {
    api.work.mockReturnValue([{ ...work, metadata: { ...work.metadata, ...owner } }]);
    view.rerender(<ManifestWorkDetail />);
    expect(screen.queryByRole('button', { name: 'Edit Spec' })).toBeNull();
  }
});

it('keeps completed standalone work terminal while allowing reviewed deletion', () => {
  const work = { ...resource('hub', 'job'), kind: 'ManifestWork', manifestCount: 0 };
  api.work.mockReturnValue([
    {
      ...work,
      jsonData: {
        metadata: { ...work.metadata, generation: 3 },
        spec: { deleteOption: { ttlSecondsAfterFinished: 90 } },
        status: {
          conditions: [
            {
              type: 'Complete',
              status: 'True',
              observedGeneration: 2,
              lastTransitionTime: '2026-01-01T00:00:00Z',
            },
          ],
        },
      },
    },
  ]);
  const view = render(<ManifestWorkDetail />);
  expect(screen.getByText(/2026-01-01T00:01:30.000Z/)).toBeTruthy();
  expect(screen.getByText(/CleanUpCompletedManifestWork · Unknown/)).toBeTruthy();
  const gates = [{ feature: 'CleanUpCompletedManifestWork', mode: 'Disable' }];
  api.managers.mockReturnValue({
    items: [
      {
        ...resource('hub', 'manager'),
        jsonData: { spec: { workConfiguration: { featureGates: gates } } },
      },
    ],
  });
  view.rerender(<ManifestWorkDetail />);
  expect(screen.getByText(/CleanUpCompletedManifestWork · Disabled/)).toBeTruthy();
  expect(screen.queryByText(/Eligible for deletion from/)).toBeNull();
  gates[0].mode = 'Enable';
  view.rerender(<ManifestWorkDetail />);
  expect(screen.getByText(/Eligible for deletion from/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Edit Spec' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Delete ManifestWork' })).toBeTruthy();
});

function resource(cluster: string, name: string, labels = {}) {
  const metadata = { name, labels };
  return { cluster, metadata, jsonData: { metadata } };
}

it('groups repeated access notices per hub while keeping different failures visible', () => {
  const denied = { status: 403, cluster: 'east', message: 'denied in first namespace' };
  api.sets.mockReturnValue({
    items: [],
    error: denied,
    errors: [
      denied,
      { ...denied, message: 'denied in second namespace' },
      { ...denied, cluster: 'west' },
      { status: 401, cluster: 'east', message: 'expired' },
    ],
  });
  api.members.mockReturnValue({ items: [], error: null });
  api.bindings.mockReturnValue({ items: [], error: null });
  render(<ClusterSets />);
  expect(screen.getAllByText(/permission to read .*cluster sets/)).toHaveLength(2);
  expect(screen.getByText(/Sign in to read .*cluster sets/)).toBeTruthy();
});

it('keeps set membership on its hub and distinguishes denied reads from empty sets', async () => {
  const global = resource('a', 'global');
  api.sets.mockReturnValue({
    items: [
      ...['a', 'b', 'c'].map(hub => resource(hub, 'east')),
      {
        ...global,
        jsonData: {
          ...global.jsonData,
          spec: {
            clusterSelector: {
              selectorType: 'LabelSelector',
              labelSelector: { matchExpressions: [{ key: 'env', operator: 'Exists' }] },
            },
          },
        },
      },
    ],
  });
  api.members.mockReturnValue({
    items: [
      resource('a', 'west-1', { env: 'test' }),
      resource('b', 'east-1', { 'cluster.open-cluster-management.io/clusterset': 'east' }),
    ],
    clusterResults: {
      a: { isSuccess: true },
      b: { isSuccess: true },
      c: { error: { status: 403 } },
    },
  });
  api.bindings.mockReturnValue({
    items: [
      {
        ...resource('a', 'east'),
        jsonData: {
          status: {
            conditions: [{ type: 'Bound', status: 'False', reason: 'ClusterSetNotFound' }],
          },
        },
      },
    ],
  });
  render(<ClusterSets />);
  const rows = screen.getAllByRole('row');
  expect(within(rows[0]).getByText('0')).toBeTruthy();
  expect(within(rows[2]).getByText('Unavailable')).toBeTruthy();
  // Member links are only mounted once a set's panel is opened.
  expect(screen.queryByText('east-1')).toBeNull();
  for (const row of [rows[1], rows[3]]) fireEvent.click(within(row).getByText(/^Members/));
  expect(await within(rows[1]).findByText('east-1')).toBeTruthy();
  expect(await within(rows[3]).findByText('west-1')).toBeTruthy();
  expect(within(rows[4]).getByText('ClusterSetNotFound')).toBeTruthy();
  expect(api.bindings).toHaveBeenCalledWith(expect.objectContaining({ namespace: ['fleet'] }));
});

it('refreshes an open set when only the member changes and the count stays the same', async () => {
  api.sets.mockReturnValue({ items: [resource('hub', 'east')] });
  api.bindings.mockReturnValue({ items: [resource('hub', 'east')] });
  const members = (name: string) => ({
    items: [resource('hub', name, { 'cluster.open-cluster-management.io/clusterset': 'east' })],
  });
  api.members.mockReturnValue(members('east-1'));
  const view = render(<ClusterSets />);
  fireEvent.click(screen.getByText('Members (1)'));
  expect(await screen.findByText('east-1')).toBeTruthy();

  api.members.mockReturnValue(members('east-2'));
  view.rerender(<ClusterSets />);
  expect(screen.queryByText('east-1')).toBeNull();
  expect(screen.getByText('east-2')).toBeTruthy();
});

it('shows selectors together and resolves group zero from the decision name when labels are absent', () => {
  api.placement.mockReturnValue([
    {
      ...resource('hub', 'app'),
      numberOfSelectedClusters: 1,
      jsonData: {
        spec: {
          predicates: [
            {
              requiredClusterSelector: {
                labelSelector: { matchLabels: { region: 'west' } },
                claimSelector: { matchExpressions: [{ key: 'platform', operator: 'Exists' }] },
                celSelector: { celExpressions: ['cluster.name == "west"'] },
              },
            },
          ],
        },
        status: {
          decisionGroups: [
            {
              decisionGroupIndex: 0,
              decisionGroupName: 'canary',
              decisions: ['app-1'],
              clusterCount: 1,
            },
          ],
        },
      },
    },
  ]);
  api.decisions.mockReturnValue({
    items: [{ ...resource('hub', 'app-1'), decisions: [{ clusterName: 'west', score: 0 }] }],
  });
  render(<PlacementDetail />);
  const criteria = rowOf(/cluster.name ==/);
  expect(criteria.getByText(/region/)).toBeTruthy();
  expect(criteria.getByText(/platform/)).toBeTruthy();
  const west = rowOf('west');
  expect(west.getByText('#0 · canary')).toBeTruthy();
  expect(west.getByText('0')).toBeTruthy();
});

it('does not report a previous manifest generation as available after editing the work', () => {
  const status = (name: string, observedGeneration: number) => ({
    resourceMeta: { name },
    conditions: [
      { type: 'Applied', status: 'True', observedGeneration },
      { type: 'Available', status: 'True' },
    ],
  });
  api.work.mockReturnValue([
    {
      ...resource('hub', 'app'),
      manifestCount: 1,
      jsonData: {
        metadata: { generation: 2 },
        status: {
          resourceStatus: { manifests: [status('old-config', 1), status('new-config', 2)] },
        },
      },
    },
  ]);
  render(<ManifestWorkDetail />);
  expect(screen.queryByText('old-config')).toBeNull();
  expect(screen.getByText('new-config')).toBeTruthy();
});

it('shows failure details and preserves false, zero and structured feedback on the affected manifest', () => {
  api.work.mockReturnValue([
    {
      ...resource('hub', 'app'),
      manifestCount: 2,
      jsonData: {
        status: {
          resourceStatus: {
            manifests: [
              {
                resourceMeta: { name: 'api' },
                conditions: [
                  { type: 'Degraded', status: 'True', reason: 'HealthCheckFailed' },
                  {
                    type: 'Applied',
                    status: 'False',
                    reason: 'ApplyFailed',
                    message: 'quota exceeded',
                  },
                ],
                statusFeedback: {
                  values: [
                    { name: 'ready', fieldValue: { boolean: false } },
                    { name: 'replicas', fieldValue: { integer: 0 } },
                    { name: 'ports', fieldValue: { jsonRaw: '[443]' } },
                  ],
                },
              },
              {
                resourceMeta: { name: 'web' },
                conditions: [
                  { type: 'Applied', status: 'True', reason: 'Successful' },
                  { type: 'Degraded', status: 'False', reason: 'Healthy' },
                ],
              },
            ],
          },
        },
      },
    },
  ]);
  render(<ManifestWorkDetail />);
  const apiRow = rowOf('api');
  expect(apiRow.getByText(/ApplyFailed.*quota exceeded/)).toBeTruthy();
  expect(apiRow.getByText(/HealthCheckFailed/)).toBeTruthy();
  for (const value of ['false', '0', '[443]']) expect(apiRow.getByText(value)).toBeTruthy();
  expect(screen.queryByText(/Successful|Healthy/)).toBeNull();
});

it('overrides built-in weights in Additive mode and omits defaults in Exact mode', () => {
  const disabled = { scoreCoordinate: { type: 'BuiltIn', builtIn: 'Steady' }, weight: 0 };
  expect(Object.fromEntries(prioritizers('Additive', [disabled]).builtIns)).toEqual({
    Balance: 1,
    Steady: 0,
  });
  expect(
    Object.fromEntries(
      prioritizers('Exact', [disabled, { scoreCoordinate: { builtIn: 'Balance' } }]).builtIns
    )
  ).toEqual({ Steady: 0, Balance: 1 });
});

it('uses the configured resource and score, retaining raw values but zeroing expired contributions', () => {
  const scoreCoordinate = { type: 'AddOn', addOn: { resourceName: 'cost', scoreName: 'price' } };
  api.placement.mockReturnValue([
    {
      ...resource('hub', 'app'),
      numberOfSelectedClusters: 0,
      jsonData: {
        spec: {
          prioritizerPolicy: { mode: 'Exact', configurations: [{ scoreCoordinate, weight: -2 }] },
        },
      },
    },
  ]);
  api.decisions.mockReturnValue({ items: [], error: null });
  function report(name: string, namespace: string, validUntil?: string) {
    return {
      cluster: 'hub',
      metadata: { name, namespace },
      jsonData: { status: { validUntil } },
      scores: [
        { name: 'other', value: 88 },
        { name: 'price', value: 4 },
      ],
    };
  }
  api.scores.mockReturnValue({
    items: [
      report('cost', 'east'),
      report('cost', 'west', '2001-01-01T00:00:00Z'),
      report('ignored', 'unrelated'),
    ],
  });
  render(<PlacementDetail />);
  expect(api.scores).toHaveBeenCalledWith({ clusters: ['hub'] });
  expect(screen.queryByText('unrelated')).toBeNull();
  expect(rowOf('east').getByText('-8')).toBeTruthy();
  const west = rowOf('west');
  expect(west.getByText('4')).toBeTruthy();
  expect(west.getByText('0')).toBeTruthy();
  expect(west.getByText(/Expired/)).toBeTruthy();
});

it('shows root compliance and only the violation history of its replicas on the same hub', () => {
  api.policy.mockReturnValue([
    {
      cluster: 'hub',
      metadata: { namespace: 'fleet', name: 'app' },
      jsonData: { status: { status: [{ clustername: 'east', compliant: 'NonCompliant' }] } },
    },
  ]);
  function copy(hub: string, root: string, message: string) {
    return {
      cluster: hub,
      metadata: {
        namespace: 'east',
        labels: { 'policy.open-cluster-management.io/root-policy': root },
      },
      jsonData: {
        status: {
          details: [
            {
              templateMeta: { name: 'audit' },
              compliant: 'NonCompliant',
              history: [{ message }, { message: 'Previous event' }],
            },
          ],
        },
      },
    };
  }
  api.copies.mockReturnValue({
    items: [
      copy('hub', 'fleet.app', 'Missing ConfigMap'),
      copy('other', 'fleet.app', 'Wrong hub'),
      copy('hub', 'fleet.other', 'Wrong policy'),
    ],
  });
  render(<PolicyDetail />);
  expect(api.copies).toHaveBeenCalledWith({
    clusters: ['hub'],
    labelSelector: 'policy.open-cluster-management.io/root-policy=fleet.app',
  });
  expect(screen.getAllByText('NonCompliant')).toHaveLength(2);
  expect(screen.getByText('Missing ConfigMap')).toBeTruthy();
  expect(screen.getByText(/Previous event/)).toBeTruthy();
  expect(screen.queryByText(/Wrong/)).toBeNull();
});

it('uses one fleet selector and omits a leftover replica after its cluster leaves', () => {
  const status = ['east', 'west'].map(clustername => ({
    clustername,
    clusternamespace: clustername,
  }));
  api.policy.mockReturnValue([
    {
      cluster: 'hub',
      metadata: { namespace: 'fleet', name: 'app' },
      jsonData: { status: { status } },
    },
  ]);
  api.copies.mockReturnValue({
    items: ['east', 'west', 'unassigned'].map(namespace => ({
      cluster: 'hub',
      metadata: {
        namespace,
        labels: { 'policy.open-cluster-management.io/root-policy': 'fleet.app' },
      },
      jsonData: { status: { details: [{ templateMeta: { name: 'report-' + namespace } }] } },
    })),
  });
  render(<PolicyDetail />);
  expect(api.copies).toHaveBeenCalledWith({
    clusters: ['hub'],
    labelSelector: 'policy.open-cluster-management.io/root-policy=fleet.app',
  });
  expect(screen.getByText('report-west')).toBeTruthy();
  expect(screen.getByText('report-east')).toBeTruthy();
  expect(screen.queryByText('report-unassigned')).toBeNull();
});

it('keeps policy reports within the managed namespaces from the root when available', () => {
  api.policy.mockReturnValue([
    {
      cluster: 'hub',
      metadata: { namespace: 'fleet', name: 'app' },
      jsonData: { status: { status: [{ clustername: 'east', clusternamespace: 'east-ns' }] } },
    },
  ]);
  api.copies.mockReturnValue({ items: [] });
  render(<PolicyDetail />);
  expect(api.copies).toHaveBeenCalledWith(
    expect.objectContaining({ namespace: ['east-ns'], clusters: ['hub'] })
  );
});

it('distinguishes an unreadable binding from a confirmed empty PolicySet distribution', () => {
  api.copies.mockReturnValue({ items: [] });
  api.bindings.mockReturnValue({ items: [], error: { status: 403, message: 'denied' } });
  api.decisions.mockReturnValue({ items: [] });
  const item = {
    cluster: 'hub',
    kind: 'PolicySet',
    metadata: { name: 'guardrails', namespace: 'fleet' },
    jsonData: {
      spec: { policies: ['audit'], exclusions: [{ policyName: 'audit', clusterNames: ['east'] }] },
    },
  } as unknown as PolicySet;
  const view = render(<Governance item={item} disabled />);
  expect(screen.queryByText(/No current matching target/)).toBeNull();
  expect(screen.getByText(/Targets may be incomplete/)).toBeTruthy();
  api.bindings.mockReturnValue({ items: [] });
  view.rerender(<Governance item={item} disabled />);
  expect(screen.getByText(/No current matching target.*east/)).toBeTruthy();
});

it('shows a confirmed zero selection without waiting for a placement decision shard', () => {
  api.placements.mockReturnValue({
    items: [
      {
        metadata: { namespace: 'fleet', name: 'demo' },
        jsonData: { status: { numberOfSelectedClusters: 0 } },
      },
    ],
  });
  api.bindings.mockReturnValue({ items: [] });
  api.decisions.mockReturnValue({ items: [] });
  const policy = {
    ...resource('hub', 'pol'),
    jsonData: { status: { placement: [{ placementBinding: 'link', placement: 'demo' }] } },
  } as unknown as Policy;
  render(<PolicyPaths policy={policy} />);
  expect(screen.queryByText('Waiting for placement decisions')).toBeNull();
  expect(rowOf('link').getByText('Unknown')).toBeTruthy();
  api.placements.mockReset();
});
it('ignores cached policy routing data when the connection loses access', () => {
  const error = { status: 403, message: 'denied' };
  api.bindings.mockReturnValue({
    error,
    items: [
      {
        metadata: { name: 'link' },
        jsonData: { bindingOverrides: { remediationAction: 'enforce' } },
      },
    ],
  });
  api.decisions.mockReturnValue({
    error,
    items: [
      {
        metadata: { labels: { 'cluster.open-cluster-management.io/placement': 'demo' } },
        decisions: [{ clusterName: 'stale-cluster' }],
      },
    ],
  });
  const policy = {
    ...resource('hub', 'pol'),
    jsonData: { status: { placement: [{ placementBinding: 'link', placement: 'demo' }] } },
  } as unknown as Policy;
  render(<PolicyPaths policy={policy} />);
  expect(screen.queryByText(/stale-cluster/)).toBeNull();
  expect(screen.queryByText(/enforce/)).toBeNull();
});
it('keeps both versions readable when a dry run exceeds the line diff limit', () => {
  const lines = (side: string) => Array.from({ length: 1100 }, (_, i) => side + i).join('\n');
  render(<YamlDiff before={lines('original')} after={lines('admitted')} />);
  expect(screen.getByText(/original1099/)).toBeTruthy();
  expect(screen.getByText(/admitted1099/)).toBeTruthy();
});

it('previews effective policy and add-on changes when one of two placements stops selecting east', () => {
  const names = ['base', 'strict'];
  const metadata = (name: string) => ({ namespace: 'team', name });
  api.placements.mockReturnValue({
    items: names.map(name => ({ metadata: metadata(name), jsonData: {} })),
  });
  api.decisions.mockReturnValue({
    items: names.map(name => ({
      metadata: {
        ...metadata('pd-' + name),
        labels: { 'cluster.open-cluster-management.io/placement': name },
      },
      decisions: [{ clusterName: 'east' }],
    })),
  });
  api.bindings.mockReturnValue({
    items: names.map(name => ({
      metadata: metadata(name),
      jsonData: {
        placementRef: { apiGroup: 'cluster.open-cluster-management.io', kind: 'Placement', name },
        subjects: [
          { apiGroup: 'policy.open-cluster-management.io', kind: 'Policy', name: 'guard' },
        ],
        ...(name === 'strict'
          ? { subFilter: 'restricted', bindingOverrides: { remediationAction: 'enforce' } }
          : {}),
      },
    })),
  });
  api.copies.mockReturnValue({
    items: [{ metadata: metadata('guard'), jsonData: { spec: { remediationAction: 'inform' } } }],
  });
  const config = (name: string) => ({ resource: 'addondeploymentconfigs', name });
  const placements = names.map(name => ({
    ...metadata(name),
    configs: [config(name + '-config')],
  }));
  api.definitions.mockReturnValue({
    items: [
      {
        metadata: { name: 'metrics' },
        jsonData: { spec: { installStrategy: { type: 'Placements', placements } } },
      },
    ],
  });
  api.installations.mockReturnValue({ items: [] });
  const preview = () => (
    <PlacementTargetChanges
      added={[]}
      selected={new Set(['east'])}
      hub="hub"
      namespace="team"
      name="strict"
      removed={['east']}
    />
  );
  const view = render(preview());
  expect(rowOf('team/guard').getByText('enforce → inform')).toBeTruthy();
  expect(rowOf('metrics').getByText(/strict-config → .*base-config/)).toBeTruthy();
  expect(screen.queryByText('Remove')).toBeNull();
  api.installations.mockReturnValue({
    items: [
      {
        metadata: { name: 'metrics', namespace: 'east' },
        jsonData: { spec: { configs: [config('local')] } },
      },
    ],
  });
  view.rerender(preview());
  expect(screen.queryByText('metrics')).toBeNull();
  api.installations.mockReturnValue({ items: [], error: { status: 403, message: 'denied' } });
  view.rerender(preview());
  expect(rowOf('metrics').getByText('Configuration unknown')).toBeTruthy();
  api.placements.mockReset();
});

it('shows deletion blockers in effective cleanup order without hiding a denied resource list', () => {
  const cluster = {
    metadata: { deletionTimestamp: '2026-01-01T00:00:00Z', finalizers: ['cluster-cleanup'] },
    jsonData: {
      status: {
        conditions: [
          {
            type: 'Deleting',
            status: 'False',
            reason: 'ResourceRemaining',
            message: 'one finalizer pending',
          },
        ],
      },
    },
  } as unknown as ManagedCluster;
  const work = (name: string, priority: string) =>
    ({
      metadata: {
        name,
        annotations: {
          'open-cluster-management.io/cleanup-priority': priority,
        },
        finalizers: [name + '-cleanup'],
      },
    } as unknown as ManifestWork);
  const list = [work('last', '100'), work('first', '101'), work('next', '7')];
  render(
    <ClusterDeletion
      cluster={cluster}
      works={{ items: list, error: null }}
      addons={{ items: null, error: { status: 403, message: 'Forbidden' } }}
    />
  );
  expect(screen.getByText(/ResourceRemaining · one finalizer pending/)).toBeTruthy();
  expect(screen.getByText(/cluster-cleanup/)).toBeTruthy();
  expect(screen.getAllByRole('row').map(row => row.querySelector('td').textContent)).toEqual([
    'first',
    'next',
    'last',
  ]);
  expect(screen.getByText('last-cleanup')).toBeTruthy();
  expect(screen.getByText(/permission to read ManagedClusterAddOn/)).toBeTruthy();
});

it('uses the selected hub debugger for saved and draft placements, discarding stale and partial results', async () => {
  const metadata = { namespace: 'apps', name: 'web', resourceVersion: '123' };
  const placement = {
    cluster: 'east',
    metadata,
    jsonData: { metadata, spec: { numberOfClusters: 1 } },
  } as Placement;
  const props = { placement, selected: new Set(['old']), eligible: ['a', 'b', 'c', 'd'] };
  const view = render(<Simulation {...props} />);
  expect(screen.queryByRole('button')).toBeNull();
  const manager = {
    ...resource('east', 'demo'),
    jsonData: {
      spec: {
        placementConfiguration: {
          featureGates: [{ feature: 'PlacementDebugServer', mode: 'Enable' }],
        },
      },
    },
  };
  api.managers.mockReturnValue({ items: [manager] });
  view.rerender(<Simulation {...props} />);
  const result = {
    placement: placement.jsonData,
    filteredPipelineResults: [
      { name: 'Predicate', filteredClusters: ['a', 'c', 'd'] },
      { name: 'Predicate,TaintToleration', filteredClusters: ['a', 'd'] },
    ],
    prioritizeResults: [{ name: 'Balance', weight: 2, scores: { a: 1, d: 3 } }],
    aggregatedScores: [
      { clusterName: 'a', score: 2 },
      { clusterName: 'd', score: 6 },
    ],
  };
  api.request.mockResolvedValueOnce(result);
  fireEvent.click(screen.getByRole('button', { name: 'Simulate current Placement' }));
  expect(await screen.findByText('Predicted targets · d')).toBeTruthy();
  expect(screen.getByText('Balance · 3 × 2 = 6')).toBeTruthy();
  expect(screen.getByText('Removed · old')).toBeTruthy();
  expect(within(screen.getByText('TaintToleration').closest('tr')).getByText('c')).toBeTruthy();
  const path =
    '/api/v1/namespaces/open-cluster-management-hub/services/https:demo-placement:https/proxy/debug/placements/';
  expect(api.request).toHaveBeenCalledWith(
    path + 'apps/web',
    expect.objectContaining({ cluster: 'east', method: 'GET' })
  );
  view.rerender(<Simulation {...props} snapshot={[{ zone: 'new' }]} />);
  expect(screen.queryByText('Predicted targets · d')).toBeNull();
  const proposed = {
    numberOfClusters: 0,
    tolerations: [{ key: 'drain', value: '', tolerationSeconds: 0 }],
  };
  const normalized = { numberOfClusters: 0, tolerations: [{ key: 'drain', tolerationSeconds: 0 }] };
  view.rerender(<Simulation {...props} proposed={proposed} />);
  expect(screen.queryByText('Predicted targets · d')).toBeNull();
  api.request.mockResolvedValueOnce({ ...result, placement: { metadata, spec: normalized } });
  fireEvent.click(screen.getByRole('button', { name: 'Simulate proposed Placement' }));
  expect(await screen.findByText('Predicted targets · None')).toBeTruthy();
  const [url, options] = api.request.mock.calls[1];
  expect(url).toBe(path);
  expect(options.method).toBe('POST');
  expect(JSON.parse(options.body)).toEqual({
    apiVersion: 'cluster.open-cluster-management.io/v1beta1',
    kind: 'Placement',
    metadata: { namespace: 'apps', name: 'web' },
    spec: proposed,
  });
  api.request.mockResolvedValueOnce({
    ...result,
    placement: { metadata, spec: proposed },
    aggregatedScores: [],
  });
  fireEvent.click(screen.getByRole('button'));
  expect(await screen.findByText('The scheduler returned incomplete results.')).toBeTruthy();
  expect(screen.queryByText(/Predicted targets/)).toBeNull();
  api.request.mockRejectedValueOnce(new Error('Forbidden'));
  fireEvent.click(screen.getByRole('button', { name: 'Simulate proposed Placement' }));
  expect(await screen.findByText(/Forbidden/)).toBeTruthy();
  fireEvent.click(screen.getByText('Import a debugger response'));
  const field = screen.getByLabelText('Debugger response (JSON)');
  const submit = screen.getByRole('button', { name: 'Show results' });
  const paste = (spec: object, response = result) => {
    fireEvent.change(field, {
      target: { value: JSON.stringify({ ...response, placement: { metadata, spec } }) },
    });
    fireEvent.click(submit);
  };
  paste(normalized, {
    ...result,
    aggregatedScores: [
      { clusterName: 'a', score: 8 },
      { clusterName: 'd', score: 6 },
    ],
  });
  expect(screen.queryByText(/Predicted targets/)).toBeNull();
  paste(normalized, {
    ...result,
    filteredPipelineResults: [
      { name: 'Predicate', filteredClusters: ['d'] },
      result.filteredPipelineResults[1],
    ],
  });
  expect(screen.queryByText(/Predicted targets/)).toBeNull();
  paste({ ...normalized, tolerations: [{ key: 'drain' }] });
  expect(screen.queryByText(/Predicted targets/)).toBeNull();
  paste({ ...proposed, clusterSets: ['other'] });
  expect(screen.queryByText(/Predicted targets/)).toBeNull();
  paste({
    ...proposed,
    prioritizerPolicy: {},
    decisionStrategy: { groupStrategy: { clustersPerDecisionGroup: 0 } },
  });
  expect(screen.getByText('Predicted targets · None')).toBeTruthy();
  expect(screen.getByText(/Imported result/)).toBeTruthy();
  expect(api.request).toHaveBeenCalledTimes(4);
});

it('sends CRD defaults to the debugger, preserving explicit zero and rejecting a zero-weight replay', async () => {
  const metadata = { name: 'example', namespace: 'team' };
  const placement = { cluster: 'east', metadata, jsonData: { spec: {} } } as Placement;
  api.managers.mockReturnValue({
    items: [
      {
        ...resource('east', 'manager'),
        jsonData: {
          spec: {
            placementConfiguration: {
              featureGates: [{ feature: 'PlacementDebugServer', mode: 'Enable' }],
            },
          },
        },
      },
    ],
  });
  const included = {
    scoreCoordinate: { type: 'AddOn', addOn: { resourceName: 'cost', scoreName: 'price' } },
  };
  const disabled = { scoreCoordinate: { builtIn: 'Steady' }, weight: 0 };
  const spec = {
    numberOfClusters: 1,
    prioritizerPolicy: { mode: 'Exact', configurations: [included, disabled] },
  };
  const result = {
    placement: { metadata, spec },
    filteredPipelineResults: ['Predicate', 'TaintToleration'].map(name => ({
      name,
      filteredClusters: ['a', 'z'],
    })),
    aggregatedScores: [
      { clusterName: 'a', score: 0 },
      { clusterName: 'z', score: 0 },
    ],
  };
  render(
    <Simulation
      placement={placement}
      proposed={spec}
      eligible={['a', 'z']}
      selected={new Set(['a'])}
      renderImpact={result =>
        result && (
          <span>
            Change {result.removed.join(',')} → {result.added.join(',')}
          </span>
        )
      }
    />
  );
  api.request.mockResolvedValueOnce(result);
  fireEvent.click(screen.getByRole('button'));
  expect(
    await screen.findByText('The response does not match this Placement and spec.')
  ).toBeTruthy();
  const draft = JSON.parse(api.request.mock.calls[0][1].body);
  expect(draft.spec.prioritizerPolicy.configurations).toEqual([
    { ...included, weight: 1 },
    { scoreCoordinate: { type: 'BuiltIn', builtIn: 'Steady' }, weight: 0 },
  ]);
  expect(included).not.toHaveProperty('weight');
  delete draft.spec.prioritizerPolicy.configurations[1].weight;
  api.request.mockResolvedValueOnce({
    ...result,
    placement: draft,
    prioritizeResults: [{ name: 'price', weight: 1, scores: { a: 0, z: 4 } }],
    aggregatedScores: [
      { clusterName: 'a', score: 0 },
      { clusterName: 'z', score: 4 },
    ],
  });
  fireEvent.click(screen.getByRole('button', { name: 'Simulate proposed Placement' }));
  expect(await screen.findByText('Predicted targets · z')).toBeTruthy();
  expect(screen.getByText('Change a → z')).toBeTruthy();
  api.request.mockRejectedValueOnce(new Error('disconnected'));
  fireEvent.click(screen.getByRole('button', { name: 'Simulate proposed Placement' }));
  await screen.findByText(/disconnected/);
  expect(screen.queryByText('Change a → z')).toBeNull();
});

it('preserves shared distribution when labels switch placements and flags uncertain replacements', () => {
  const namespace = 'apps';
  const metadata = (name: string) => ({ name, namespace });
  const names = ['blue', 'green'];
  const labels = { 'cluster.open-cluster-management.io/clusterset': 'red' };
  const member = { metadata: { name: 'east', labels: { ...labels, team: 'blue' } } };
  api.members.mockReturnValue({ items: [{ metadata: member.metadata, jsonData: member }] });
  api.sets.mockReturnValue({ items: [{ jsonData: { metadata: { name: 'red' } } }] });
  const placements = names.map(team => ({
    metadata: metadata(team),
    jsonData: {
      spec: {
        predicates: [{ requiredClusterSelector: { labelSelector: { matchLabels: { team } } } }],
      },
    },
  }));
  api.placements.mockReturnValue({ items: placements });
  api.decisions.mockReturnValue({
    items: names.map(team => ({
      metadata: {
        ...metadata(team + '-1'),
        labels: { 'cluster.open-cluster-management.io/placement': team },
      },
      decisions: team === 'blue' ? [{ clusterName: 'east' }] : [],
    })),
  });
  const bindings = names.map(name => ({
    metadata: metadata(name),
    jsonData: {
      placementRef: { name, kind: 'Placement', apiGroup: 'cluster.open-cluster-management.io' },
      subjects: [{ kind: 'Policy', apiGroup: 'policy.open-cluster-management.io', name: 'guard' }],
    },
  }));
  api.bindings.mockReturnValue({
    items: [{ metadata: metadata('red'), jsonData: {} }, ...bindings],
  });
  api.copies.mockReturnValue({
    items: [{ metadata: metadata('guard'), jsonData: { spec: { remediationAction: 'inform' } } }],
  });
  api.installations.mockReturnValue({ items: [] });
  api.definitions.mockReturnValue({
    items: [
      {
        metadata: { name: 'logs' },
        jsonData: {
          spec: { installStrategy: { type: 'Placements', placements: names.map(metadata) } },
        },
      },
    ],
  });
  const preview = () => (
    <ClusterImpact hub="hub" change={{ member: 'east', labels: { ...labels, team: 'green' } }} />
  );
  api.replicaSets.mockReturnValue({
    items: [{ metadata: metadata('store'), placementRefs: names.map(name => ({ name })) }],
  });
  const view = render(preview());
  expect(rowOf('apps/store').getByText('Add to distribution')).toBeTruthy();
  expect(rowOf('apps/green').getByText('east')).toBeTruthy();
  expect(screen.queryByText('Remove')).toBeNull();
  expect(screen.queryByText('logs')).toBeNull();
  Object.assign(bindings[1].jsonData, { bindingOverrides: { remediationAction: 'enforce' } });
  view.rerender(preview());
  expect(rowOf('apps/guard').getByText('inform → enforce')).toBeTruthy();
  Object.assign(placements[1].jsonData.spec, { numberOfClusters: 1 });
  view.rerender(preview());
  expect(rowOf('apps/guard').getByText('Unknown')).toBeTruthy();
  expect(rowOf('apps/store').getByText('Unknown')).toBeTruthy();
  expect(rowOf('logs').getByText('Unknown')).toBeTruthy();
  api.placements.mockReset();
});
