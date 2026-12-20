import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InstallAddOn, InstallationActions } from '../addons/AddOnActions';
import { CreateAccess } from '../clusters/Access';
import { ClusterActions } from '../clusters/ClusterActions';
import JoinCluster from '../clusters/JoinCluster';
import { registrationIdentity } from '../clusters/registration';
import { BindSet, ChangeMembership, UnbindSet } from '../clusters/SetActions';
import { admissionDiff } from '../common/DryRun';
import { DeleteResource } from '../common/ResourceActions';
import { SpecEditor, validWorkDraft } from '../common/SpecEditor';
import { fieldsRequest } from '../common/writes';
import { DeletionImpact } from '../manifestwork/DeletionImpact';
import { CreateDistribution } from '../placements/CreateDistribution';
import type {
  ClusterManagementAddOn,
  ManagedCluster,
  ManagedClusterAddOn,
  ManagedClusterSet,
  ManagedClusterSetBinding,
  ManifestWork,
  ManifestWorkReplicaSet,
  Placement,
} from '../resources';
import { ClusterPermission } from '../resources';
import { i18n } from './i18n';

const managers = vi.hoisted(() => vi.fn());
const request = vi.hoisted(() => vi.fn());
vi.mock('@kinvolk/headlamp-plugin/lib', () => ({
  useTranslation: () => ({ t: i18n.t.bind(i18n) }),
  K8s: { cluster: { getAllowedNamespaces: () => [] } },
  ApiProxy: { clusterRequest: request },
}));
vi.mock('@kinvolk/headlamp-plugin/lib/components/common', () => ({
  SimpleTable: () => null,
  StatusLabel: () => null,
}));
vi.mock('../resources', () => ({
  ClusterManager: { useList: () => managers() ?? { items: [] } },
  ClusterPermission: {
    kind: 'ClusterPermission',
    apiName: 'clusterpermissions',
    apiVersion: 'rbac.open-cluster-management.io/v1alpha1',
    isNamespaced: true,
  },
  Placement: {
    useList: () => ({ items: [{ metadata: { name: 'example' }, jsonData: {} }] }),
    useGet: () => [null, null],
  },
  ManagedCluster: { useList: () => ({ items: [] }), useGet: () => [null, null] },
  ManagedClusterSet: { useList: () => ({ items: [] }), useGet: () => [null, null] },
  ManagedClusterSetBinding: {
    useList: () => ({ items: [] }),
    useGet: () => [null, { status: 404 }],
    apiVersion: 'cluster.open-cluster-management.io/v1beta2',
    apiName: 'managedclustersetbindings',
    kind: 'ManagedClusterSetBinding',
  },
  ManifestWorkReplicaSet: {
    useGet: () => [null, { status: 404 }],
    apiVersion: 'work.open-cluster-management.io/v1alpha1',
    apiName: 'manifestworkreplicasets',
    kind: 'ManifestWorkReplicaSet',
  },
  PlacementDecision: {
    useList: () => ({
      items: [
        {
          metadata: { labels: { 'cluster.open-cluster-management.io/placement': 'example' } },
          decisions: [{ clusterName: 'edge-west' }],
        },
      ],
    }),
  },
  ManifestWork: {
    useList: () => ({ items: [] }),
    useGet: () => [
      {
        metadata: { uid: 'saved', generation: 2 },
        jsonData: {
          metadata: { generation: 2 },
          status: {
            conditions: [
              { type: 'Applied', status: 'False', observedGeneration: 2, message: 'Apply failed' },
            ],
          },
        },
      },
      null,
    ],
    apiVersion: 'work.open-cluster-management.io/v1',
    apiName: 'manifestworks',
    kind: 'ManifestWork',
  },
  ClusterManagementAddOn: { useList: () => ({ items: [], error: null }) },
  ManagedClusterAddOn: {
    useList: () => ({ items: [], error: null }),
    apiVersion: 'addon.open-cluster-management.io/v1beta1',
    apiName: 'managedclusteraddons',
    kind: 'ManagedClusterAddOn',
  },
}));

const hub = 'hub-reader-2';
const managed = {
  cluster: hub,
  kind: 'ManagedCluster',
  metadata: { name: 'east', uid: 'registered', resourceVersion: '7' },
  jsonData: { spec: { hubAcceptsClient: false } },
  _class: () => ({
    apiName: 'managedclusters',
    apiVersion: 'cluster.open-cluster-management.io/v1',
    isNamespaced: false,
  }),
} as unknown as ManagedCluster;
const placement = {
  cluster: hub,
  kind: 'Placement',
  metadata: { name: 'example', namespace: 'fleet', uid: 'placement-id', resourceVersion: '10' },
  jsonData: { spec: { numberOfClusters: 2 } },
  _class: () => ({
    apiName: 'placements',
    apiVersion: 'cluster.open-cluster-management.io/v1beta1',
    isNamespaced: true,
  }),
} as unknown as Placement;
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const isDisabled = (name: string) =>
  (screen.getByRole('button', { name }) as HTMLButtonElement).disabled;
/** The path and options of one recorded request, with its JSON body decoded. */
const sent = (call: number) => {
  const [path, opts] = request.mock.calls[call];
  return { path, opts, body: opts.body && JSON.parse(opts.body) };
};
const fill = (name: RegExp, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
const manifest = 'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: example';

beforeEach(() => {
  request.mockReset();
  managers.mockReset();
});
afterEach(cleanup);

it('creates a single multi-manifest work on the reviewed hub only on confirmation', async () => {
  request.mockResolvedValueOnce(managed).mockResolvedValueOnce({});
  render(<SpecEditor createWork item={managed} />);
  click('Create ManifestWork');
  fill(/ManifestWork Name/, 'settings');
  fill(/Manifests/, 'kind: ConfigMap');
  click('Review Changes');
  expect(screen.getByText(/Enter valid YAML/)).toBeTruthy();
  fill(/Manifests/, manifest + '\n---\n' + manifest.replace('example', 'second'));
  click('Review Changes');
  expect(request).not.toHaveBeenCalled();
  click('Confirm Creation');
  await screen.findByText(/Saved on the hub/);
  expect(request).toHaveBeenCalledTimes(2);
  const { path, opts, body } = sent(1);
  expect(path).toBe(
    '/apis/work.open-cluster-management.io/v1/namespaces/east/manifestworks?fieldValidation=Strict'
  );
  expect(opts).toMatchObject({ cluster: hub, method: 'POST' });
  expect(body).toMatchObject({
    metadata: { namespace: 'east', name: 'settings' },
    spec: {
      workload: {
        manifests: [{ metadata: { name: 'example' } }, { metadata: { name: 'second' } }],
      },
    },
  });
});

it('shows admission changes before a separate save and watches the saved work', async () => {
  request
    .mockResolvedValueOnce({
      spec: { workload: { manifests: [] }, deleteOption: { propagationPolicy: 'Foreground' } },
    })
    .mockResolvedValueOnce(managed)
    .mockResolvedValueOnce({ metadata: { uid: 'saved', generation: 2 } });
  render(<SpecEditor createWork item={managed} />);
  click('Create ManifestWork');
  fill(/ManifestWork Name/, 'settings');
  fill(/Manifests/, manifest);
  click('Review Changes');
  click('Server-side dry run');
  await screen.findByText(/The server adjusted/);
  expect(request).toHaveBeenCalledTimes(1);
  expect(sent(0).path).toMatch(/\?dryRun=All&fieldValidation=Strict$/);
  click('Confirm Creation');
  await screen.findByText(/Apply failed/);
  expect(sent(2).path).toBe(sent(0).path.replace('dryRun=All&', ''));
  expect(sent(2).opts).toEqual(sent(0).opts);
});

it('blocks confirmation after failed admission until the draft is revalidated', async () => {
  request
    .mockRejectedValueOnce(new Error('Quota exceeded'))
    .mockImplementationOnce(async (_, opts) => JSON.parse(opts.body));
  render(<SpecEditor createWork item={managed} />);
  click('Create ManifestWork');
  fill(/ManifestWork Name/, 'settings');
  fill(/Manifests/, manifest);
  click('Review Changes');
  click('Server-side dry run');
  await screen.findByText('Quota exceeded');
  expect(isDisabled('Confirm Creation')).toBe(true);
  click('Server-side dry run');
  await screen.findByText(/Server validation passed/);
  expect(isDisabled('Confirm Creation')).toBe(false);
  expect(request.mock.calls.every(([path]) => path.includes('dryRun=All'))).toBe(true);
});

it('blocks manifests containing numbers that would change in the JSON request', () => {
  render(<SpecEditor createWork item={managed} />);
  click('Create ManifestWork');
  fill(/ManifestWork Name/, 'settings');
  for (const value of ['.inf', '.nan', '9007199254740993']) {
    fill(/Manifests/, manifest + '\ndata:\n  limit: ' + value);
    click('Review Changes');
    expect(screen.getByText(/number cannot be sent accurately/)).toBeTruthy();
    expect(screen.queryByText('Confirm Creation')).toBeNull();
  }
  expect(request).not.toHaveBeenCalled();
});

it('stops creation if the selected ManagedCluster has been replaced', async () => {
  request.mockResolvedValueOnce({ metadata: { uid: 'different' } });
  render(<SpecEditor createWork item={managed} />);
  click('Create ManifestWork');
  fill(/ManifestWork Name/, 'settings');
  fill(/Manifests/, manifest);
  click('Review Changes');
  click('Confirm Creation');
  await screen.findByText(/target changed/);
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1].method).toBeUndefined();
});

it('can review the first spec of an object created without one', () => {
  render(<SpecEditor item={{ ...placement, jsonData: {} } as Placement} />);
  click('Edit Spec');
  fill(/spec \(YAML\)/, 'numberOfClusters: 1');
  click('Review Changes');
  expect(isDisabled('Confirm Update')).toBe(false);
  expect(request).not.toHaveBeenCalled();
});

it('guards the reviewed spec by identity and version and reports denied writes', async () => {
  request.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }));
  render(<SpecEditor item={placement} />);
  click('Edit Spec');
  fill(/spec \(YAML\)/, 'numberOfClusters: 0');
  click('Review Changes');
  expect(request).not.toHaveBeenCalled();
  click('Confirm Update');
  await screen.findByText('Forbidden');
  const { path, opts, body } = sent(0);
  expect(path).toBe(
    '/apis/cluster.open-cluster-management.io/v1beta1/namespaces/fleet/placements/example?fieldValidation=Strict'
  );
  expect(opts).toMatchObject({ cluster: hub, method: 'PATCH' });
  expect(body).toEqual([
    { op: 'test', path: '/metadata/uid', value: 'placement-id' },
    { op: 'test', path: '/metadata/resourceVersion', value: '10' },
    { op: 'add', path: '/spec', value: { numberOfClusters: 0 } },
  ]);
  expect(screen.queryByText(/Saved on the hub/)).toBeNull();
});

it('preserves Kubernetes file modes, booleans and quoted strings across a manifest preview', async () => {
  request.mockResolvedValueOnce(managed).mockResolvedValueOnce({});
  render(<SpecEditor createWork item={managed} />);
  click('Create ManifestWork');
  fill(/ManifestWork Name/, 'config');
  fill(
    /Manifests/,
    `apiVersion: v1
kind: Pod
metadata:
  name: sample
spec:
  automountServiceAccountToken: off
  containers:
    - name: example
      args: ["yes", "0400"]
  volumes:
    - name: config
      configMap:
        name: example
        defaultMode: 0400
---
# end`
  );
  click('Review Changes');
  click('Confirm Creation');
  await screen.findByText(/Saved on the hub/);
  const manifests = sent(1).body.spec.workload.manifests;
  expect(manifests).toHaveLength(1);
  expect(manifests[0].spec).toMatchObject({
    automountServiceAccountToken: false,
    containers: [{ args: ['yes', '0400'] }],
    volumes: [{ configMap: { defaultMode: 256 } }],
  });
});

it('keeps an invalid work draft editable without attempting a write', () => {
  const item = {
    ...placement,
    kind: 'ManifestWork',
    jsonData: { spec: {} },
  } as unknown as ManifestWork;
  render(<SpecEditor item={item} />);
  click('Edit Spec');
  for (const draft of [
    'workload: {manifests: [{apiVersion: ["/"], kind: ConfigMap, metadata: {name: test}}]}',
    'deleteOption: {propagationPolicy: {}}',
    'manifestConfigs: [{resourceIdentifier: null, updateStrategy: {type: {}}}]',
  ]) {
    fill(/spec \(YAML\)/, draft);
    click('Review Changes');
    expect(screen.getByText(/Check the manifest names/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm Update' })).toBeNull();
  }
  expect(request).not.toHaveBeenCalled();
});

it('retains a draft across a lost connection and guards the patch with the latest status version', async () => {
  request.mockResolvedValueOnce({});
  const view = render(<SpecEditor item={placement} />);
  click('Edit Spec');
  fill(/spec \(YAML\)/, 'numberOfClusters: 3');
  click('Review Changes');
  view.rerender(<SpecEditor item={placement} disabled />);
  expect(isDisabled('Confirm Update')).toBe(true);
  expect(request).not.toHaveBeenCalled();
  const updated = {
    ...placement,
    metadata: { ...placement.metadata, resourceVersion: '11' },
  } as Placement;
  view.rerender(<SpecEditor item={updated} />);
  click('Confirm Update');
  await screen.findByText(/Saved on the hub/);
  expect(sent(0).body).toContainEqual({
    op: 'test',
    path: '/metadata/resourceVersion',
    value: '11',
  });
  expect(sent(0).body.at(-1).value).toEqual({ numberOfClusters: 3 });
});

it('prevents confirmation after a competing spec change and never writes on cancel', () => {
  const view = render(<SpecEditor item={placement} />);
  click('Edit Spec');
  fill(/spec \(YAML\)/, 'numberOfClusters: 3');
  click('Review Changes');
  view.rerender(
    <SpecEditor
      item={
        {
          ...placement,
          metadata: { ...placement.metadata, resourceVersion: '11' },
          jsonData: { spec: { numberOfClusters: 4 } },
        } as Placement
      }
    />
  );
  expect(isDisabled('Confirm Update')).toBe(true);
  click('Cancel');
  expect(request).not.toHaveBeenCalled();
});

// PKCS#10 request for east:agent with the two standard OCM organizations.
const csr = {
  metadata: {
    name: 'east-abc',
    uid: 'csr-uid',
    resourceVersion: '1',
    labels: { 'open-cluster-management.io/cluster-name': 'east' },
  },
  spec: {
    username: 'system:bootstrap:abcdef',
    groups: ['system:bootstrappers:managedcluster'],
    signerName: 'kubernetes.io/kube-apiserver-client',
    usages: ['digital signature', 'key encipherment', 'client auth'],
    request: btoa(`-----BEGIN CERTIFICATE REQUEST-----
MIIBVzCB/wIBADCBnDEsMCoGA1UECgwjc3lzdGVtOm9wZW4tY2x1c3Rlci1tYW5h
Z2VtZW50OmVhc3QxODA2BgNVBAoML3N5c3RlbTpvcGVuLWNsdXN0ZXItbWFuYWdl
bWVudDptYW5hZ2VkLWNsdXN0ZXJzMTIwMAYDVQQDDClzeXN0ZW06b3Blbi1jbHVz
dGVyLW1hbmFnZW1lbnQ6ZWFzdDphZ2VudDBZMBMGByqGSM49AgEGCCqGSM49AwEH
A0IABEWdBWOMaB8eq6gFQOr0UM1UO0i7AfQrmwHwvHFf1QtumAr8CGUuOrbYClDo
YG45E5at/D7GRUv95b/8ylsfUCGgADAKBggqhkjOPQQDAgNHADBEAiB0K7seDWuC
h8LDgKmBXUzRJgm+Jqn73aHYikKMcEJ0HQIgdLx5dkZwF1ZewR0CQdCcOq6ek2+f
5Jvjw5BWb70JQ8U=
-----END CERTIFICATE REQUEST-----`),
  },
};

it('rejects a mismatched subject, wrong requester, invalid signer, or previously denied CSR', () => {
  const relabeled = {
    ...csr,
    metadata: {
      ...csr.metadata,
      name: 'west-abc',
      labels: { 'open-cluster-management.io/cluster-name': 'west' },
    },
  };
  expect(registrationIdentity(relabeled, 'west')).toBeUndefined();
  for (const override of [
    { username: 'other' },
    { groups: [] },
    { signerName: 'example.org/client' },
    { request: 'bad' },
    { usages: ['client auth', 'cert sign'] },
  ]) {
    expect(
      registrationIdentity({ ...csr, spec: { ...csr.spec, ...override } }, 'east')
    ).toBeUndefined();
  }
  expect(
    registrationIdentity({ ...csr, status: { conditions: [{ type: 'Denied' }] } }, 'east')
  ).toBeUndefined();
});

it('shows only a verified bootstrap requester for a CSR submitted by the gRPC server', async () => {
  const proxy = 'system:serviceaccount:open-cluster-management-hub:grpc-server-sa';
  const spec = {
    ...csr.spec,
    username: proxy,
    groups: ['system:serviceaccounts:open-cluster-management-hub'],
    signerName: 'open-cluster-management.io/grpc',
  };
  const forwarded = (user: string) => ({
    spec,
    metadata: { ...csr.metadata, annotations: { 'open-cluster-management.io/csr-user': user } },
  });
  const valid = forwarded(csr.spec.username);
  request.mockResolvedValueOnce({
    items: [
      { spec, metadata: csr.metadata },
      forwarded('system:open-cluster-management:east:agent'),
      { ...valid, spec: { ...spec, signerName: csr.spec.signerName } },
      { ...valid, spec: { ...spec, username: csr.spec.username } },
      valid,
    ],
  });
  render(<JoinCluster cluster={managed} />);
  click('Review Registration');
  await screen.findByRole('radio');
  expect(screen.getByText(/system:bootstrap:abcdef/)).toBeTruthy();
  expect(screen.queryByText(/grpc-server-sa/)).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

it('blocks CSR approval if the cluster was replaced during review', async () => {
  request
    .mockResolvedValueOnce({ items: [csr] })
    .mockResolvedValueOnce({ metadata: { uid: 'new' } });
  render(<JoinCluster cluster={managed} />);
  click('Review Registration');
  fireEvent.click(await screen.findByRole('radio'));
  click('Approve Selected CSR');
  await screen.findByText(/target changed/);
  expect(request.mock.calls.some(([, opts]) => opts.method)).toBe(false);
});

it('keeps admission checks for CSR approval and hub acceptance independent', async () => {
  request
    .mockResolvedValueOnce({ items: [csr] })
    .mockRejectedValueOnce(new Error('Approval denied'))
    .mockResolvedValueOnce({ spec: { hubAcceptsClient: true } });
  render(<JoinCluster cluster={managed} />);
  click('Review Registration');
  fireEvent.click(await screen.findByRole('radio'));
  click('Dry run CSR approval');
  await screen.findByText('Approval denied');
  expect(isDisabled('Approve Selected CSR')).toBe(true);
  expect(isDisabled('Accept on Hub')).toBe(false);
  click('Dry run hub acceptance');
  await screen.findByText(/Server validation passed/);
  expect(sent(1).path).toContain('/approval?dryRun=All');
  expect(sent(2).path).toContain('/managedclusters/east?dryRun=All');
  expect(request).toHaveBeenCalledTimes(3);
});

it('invalidates a successful hub acceptance dry run when the watched cluster changes', async () => {
  request
    .mockResolvedValueOnce({ items: [] })
    .mockResolvedValue({ spec: { hubAcceptsClient: true } });
  const view = render(<JoinCluster cluster={managed} />);
  click('Review Registration');
  await waitFor(() => expect(isDisabled('Dry run hub acceptance')).toBe(false));
  click('Dry run hub acceptance');
  await screen.findByText(/Server validation passed/);
  const updated = {
    ...managed,
    metadata: { ...managed.metadata, resourceVersion: 'new' },
  } as ManagedCluster;
  view.rerender(<JoinCluster cluster={updated} />);
  expect(screen.queryByText(/Server validation passed/)).toBeNull();
  expect(isDisabled('Accept on Hub')).toBe(true);
  click('Dry run hub acceptance');
  await screen.findByText(/Server validation passed/);
  expect(isDisabled('Accept on Hub')).toBe(false);
});

it('requires an explicit CSR choice and keeps certificate approval separate from hub acceptance', async () => {
  request
    .mockResolvedValueOnce({ items: [csr] })
    .mockResolvedValueOnce(managed)
    .mockResolvedValue({});
  render(<JoinCluster cluster={managed} />);
  click('Review Registration');
  const choice = await screen.findByRole('radio');
  expect(isDisabled('Approve Selected CSR')).toBe(true);
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(choice);
  click('Approve Selected CSR');
  await screen.findByText(/CSR approval recorded/);
  const approval = sent(2);
  expect(approval.path).toBe(
    '/apis/certificates.k8s.io/v1/certificatesigningrequests/east-abc/approval?fieldValidation=Strict'
  );
  expect(approval.opts).toMatchObject({ cluster: hub, method: 'PUT' });
  expect(approval.body).toMatchObject({
    metadata: csr.metadata,
    status: { conditions: [{ type: 'Approved' }] },
  });
  expect(request).toHaveBeenCalledTimes(3);
  click('Accept on Hub');
  await waitFor(() => expect(request).toHaveBeenCalledTimes(4));
  const acceptance = sent(3);
  expect(acceptance.path).toBe(
    '/apis/cluster.open-cluster-management.io/v1/managedclusters/east?fieldValidation=Strict'
  );
  expect(acceptance.body.at(-1)).toEqual({
    op: 'add',
    path: '/spec/hubAcceptsClient',
    value: true,
  });
});

it('previews current targets and rechecks the placement before creating the replica set', async () => {
  request
    .mockResolvedValueOnce({ metadata: placement.metadata, spec: placement.jsonData.spec })
    .mockResolvedValueOnce({});
  render(<CreateDistribution placement={placement} />);
  click('Create ManifestWorkReplicaSet');
  fill(/^Name/, 'monitoring');
  click('Review Changes');
  expect(screen.getByText(/Include this Placement/)).toBeTruthy();
  fill(/spec \(YAML\)/, 'number: 9007199254740993');
  click('Review Changes');
  expect(screen.getByText(/number cannot be sent accurately/)).toBeTruthy();
  fill(
    /spec \(YAML\)/,
    'placementRefs: [{name: example}]\nmanifestWorkTemplate:\n  workload:\n    manifests:\n      - apiVersion: v1\n        kind: ConfigMap\n        metadata: {name: settings}'
  );
  click('Review Changes');
  expect(screen.getByText(/Targets from current decisions.*edge-west/)).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  click('Confirm');
  await screen.findByText(/Saved on the hub/);
  expect(sent(1)).toMatchObject({
    path: '/apis/work.open-cluster-management.io/v1alpha1/namespaces/fleet/manifestworkreplicasets?fieldValidation=Strict',
    opts: { cluster: hub, method: 'POST' },
    body: {
      metadata: { name: 'monitoring', namespace: 'fleet' },
      spec: { placementRefs: [{ name: 'example' }] },
    },
  });
});

it('rejects binding creation when the set was recreated during review', async () => {
  const set = {
    ...managed,
    metadata: { ...managed.metadata, name: 'prod' },
  } as unknown as ManagedClusterSet;
  render(<BindSet set={set} />);
  click('Bind namespace');
  fill(/Namespace/, 'fleet');
  click('Review Changes');
  request.mockResolvedValueOnce({ metadata: { uid: 'other' } });
  click('Confirm');
  await screen.findByText(/target changed/);
  expect(request).toHaveBeenCalledTimes(1);
});

it('removes only the reviewed binding with UID and version preconditions', async () => {
  const binding = {
    ...placement,
    _class: () => ({
      apiName: 'managedclustersetbindings',
      apiVersion: 'cluster.open-cluster-management.io/v1beta2',
      isNamespaced: true,
    }),
  } as unknown as ManagedClusterSetBinding;
  render(<UnbindSet binding={binding} />);
  click('Unbind');
  expect(request).not.toHaveBeenCalled();
  click('Confirm');
  await screen.findByText(/Saved on the hub/);
  expect(sent(0)).toMatchObject({
    path: '/apis/cluster.open-cluster-management.io/v1beta2/namespaces/fleet/managedclustersetbindings/example',
    opts: { cluster: hub, method: 'DELETE' },
    body: { preconditions: { uid: 'placement-id', resourceVersion: '10' } },
  });
});

it('allows a manual installation with its definition owner but blocks uninstall after strategy changes', async () => {
  const definition = { ...managed, installStrategy: 'Manual' } as unknown as ClusterManagementAddOn;
  const item = {
    ...placement,
    metadata: {
      ...placement.metadata,
      ownerReferences: [{ controller: true, kind: 'ClusterManagementAddOn', uid: 'registered' }],
    },
  } as unknown as ManagedClusterAddOn;
  const view = render(<InstallationActions definition={definition} item={item} disabled={false} />);
  click('Uninstall');
  request.mockResolvedValueOnce({
    metadata: definition.metadata,
    spec: { installStrategy: { type: 'Placements' } },
  });
  click('Confirm');
  await screen.findByText(/target changed/);
  expect(request).toHaveBeenCalledTimes(1);
  view.rerender(
    <InstallationActions
      definition={{ ...definition, installStrategy: 'Placements' } as ClusterManagementAddOn}
      item={item}
      disabled={false}
    />
  );
  expect(screen.queryByText('Uninstall')).toBeNull();
});

const exclusiveSet = {
  ...managed,
  kind: 'ManagedClusterSet',
  metadata: { name: 'prod', uid: 'set-id', resourceVersion: '3' },
  jsonData: { spec: { clusterSelector: { selectorType: 'ExclusiveClusterSetLabel' } } },
  _class: () => ({
    apiName: 'managedclustersets',
    apiVersion: 'cluster.open-cluster-management.io/v1beta2',
    isNamespaced: false,
  }),
} as unknown as ManagedClusterSet;
const choose = async (label: RegExp, option: string) => {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: label }));
  fireEvent.click(await screen.findByRole('option', { name: option }));
};

it('moves a cluster to the reviewed exclusive set with identity and version preconditions', async () => {
  render(<ChangeMembership cluster={managed} sets={[exclusiveSet]} />);
  click('Change cluster set');
  await choose(/Cluster Set/, 'prod');
  click('Review Changes');
  request.mockResolvedValueOnce({
    metadata: exclusiveSet.metadata,
    spec: exclusiveSet.jsonData.spec,
  });
  click('Confirm');
  await screen.findByText(/Saved on the hub/);
  expect(sent(0).path).toBe(
    '/apis/cluster.open-cluster-management.io/v1beta2/managedclustersets/prod'
  );
  expect(sent(1)).toMatchObject({
    path: '/apis/cluster.open-cluster-management.io/v1/managedclusters/east?fieldValidation=Strict',
    opts: { cluster: hub, method: 'PATCH' },
    body: [
      { op: 'test', path: '/metadata/uid', value: 'registered' },
      { op: 'test', path: '/metadata/resourceVersion', value: '7' },
      {
        op: 'add',
        path: '/metadata/labels',
        value: { 'cluster.open-cluster-management.io/clusterset': 'prod' },
      },
    ],
  });
});

it('does not move a cluster when the reviewed set was recreated', async () => {
  render(<ChangeMembership cluster={managed} sets={[exclusiveSet]} />);
  click('Change cluster set');
  await choose(/Cluster Set/, 'prod');
  click('Review Changes');
  request.mockResolvedValueOnce({
    metadata: { uid: 'recreated' },
    spec: exclusiveSet.jsonData.spec,
  });
  click('Confirm');
  await screen.findByText(/target changed/);
  expect(request).toHaveBeenCalledTimes(1);
});

describe('installing a manual add-on', () => {
  const definition = {
    ...managed,
    kind: 'ClusterManagementAddOn',
    installStrategy: 'Manual',
    metadata: { name: 'argocd', uid: 'definition-id', resourceVersion: '2' },
    jsonData: { spec: { installStrategy: { type: 'Manual' } } },
    _class: () => ({
      apiName: 'clustermanagementaddons',
      apiVersion: 'addon.open-cluster-management.io/v1alpha1',
      isNamespaced: false,
    }),
  } as unknown as ClusterManagementAddOn;
  const clusterPath = '/apis/cluster.open-cluster-management.io/v1/managedclusters/east';
  const reads = (clusterUid: string) =>
    request.mockImplementation(async (path: string, opts: { method?: string }) =>
      opts.method
        ? {}
        : path === clusterPath
        ? { metadata: { uid: clusterUid } }
        : { metadata: definition.metadata, spec: definition.jsonData.spec }
    );
  async function review() {
    const view = render(
      <InstallAddOn cluster={managed} definitions={[definition]} installed={[]} />
    );
    click('Install add-on');
    await choose(/Add-on/, 'argocd');
    click('Review Changes');
    return view;
  }

  it('explains why an unsafe configuration value cannot be reviewed', async () => {
    render(<InstallAddOn cluster={managed} definitions={[definition]} installed={[]} />);
    click('Install add-on');
    await choose(/Add-on/, 'argocd');
    fill(/Initial configuration/, 'configs: [{resource: configs, name: 9007199254740993}]');
    click('Review Changes');
    expect(screen.getByText(/number cannot be sent accurately/)).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps the reviewed installation across an outage and a watch update that exhausts the choices', async () => {
    reads('registered');
    const view = await review();
    const renderInstall = (unavailable: boolean, installed: ManagedClusterAddOn[] = []) =>
      view.rerender(
        <InstallAddOn
          cluster={managed}
          definitions={[definition]}
          installed={installed}
          unavailable={unavailable}
        />
      );
    renderInstall(true);
    expect(screen.getByText(/Waiting for the hub connection/)).toBeTruthy();
    expect(screen.queryByText(/target changed/)).toBeNull();
    expect(isDisabled('Confirm')).toBe(true);
    expect(request).not.toHaveBeenCalled();
    renderInstall(false);
    click('Confirm');
    renderInstall(false, [{ metadata: { name: 'argocd' } } as ManagedClusterAddOn]);
    expect(await screen.findByText(/Saved on the hub/)).toBeTruthy();
    click('Close');
    await waitFor(() => expect(isDisabled('Install add-on')).toBe(true));
  });

  it('creates the add-on on the reviewed hub once the cluster and definition still match', async () => {
    reads('registered');
    await review();
    click('Confirm');
    await screen.findByText(/Saved on the hub/);
    const writes = request.mock.calls.filter(([, opts]) => opts.method);
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe(
      '/apis/addon.open-cluster-management.io/v1beta1/namespaces/east/managedclusteraddons?fieldValidation=Strict'
    );
    expect(writes[0][1]).toMatchObject({ cluster: hub, method: 'POST' });
    expect(JSON.parse(writes[0][1].body)).toMatchObject({
      kind: 'ManagedClusterAddOn',
      metadata: { name: 'argocd', namespace: 'east' },
      spec: {},
    });
  });

  it('writes nothing when the cluster was replaced during review', async () => {
    reads('replacement');
    await review();
    click('Confirm');
    await screen.findByText(/target changed/);
    expect(request.mock.calls.some(([, opts]) => opts.method)).toBe(false);
  });
});

it('requires the exact deletion name and sends the reviewed identity even after a watch update', async () => {
  const view = render(
    <DeleteResource item={exclusiveSet} disabled={false}>
      members
    </DeleteResource>
  );
  click('Delete ManagedClusterSet');
  fill(/Type prod/, 'other');
  click('Review Changes');
  expect(request).not.toHaveBeenCalled();
  expect(screen.getByText(/name does not match/)).toBeTruthy();
  fill(/Type prod/, 'prod');
  click('Review Changes');
  request.mockResolvedValueOnce({ status: 'Success' });
  click('Server-side dry run');
  await screen.findByText(/Server validation passed/);
  expect(request).toHaveBeenCalledTimes(1);
  expect(sent(0)).toMatchObject({
    opts: { method: 'DELETE' },
    body: {
      kind: 'DeleteOptions',
      dryRun: ['All'],
      preconditions: { uid: 'set-id', resourceVersion: '3' },
    },
  });
  const updated = {
    ...exclusiveSet,
    metadata: { ...exclusiveSet.metadata, resourceVersion: '4' },
  } as ManagedClusterSet;
  view.rerender(
    <DeleteResource item={updated} disabled={false}>
      members
    </DeleteResource>
  );
  click('Confirm');
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  expect(sent(1).body).not.toHaveProperty('dryRun');
  expect(sent(1)).toMatchObject({
    path: '/apis/cluster.open-cluster-management.io/v1beta2/managedclustersets/prod',
    opts: { cluster: hub, method: 'DELETE' },
    body: { preconditions: { uid: 'set-id', resourceVersion: '3' } },
  });
});

it('keeps the label draft for review against the latest membership and labels', async () => {
  const view = render(<ClusterActions item={managed} disabled={false} />);
  click('Edit labels and taints');
  fill(/YAML/, 'labels: {cluster.open-cluster-management.io/clusterset: blue}\ntaints: []');
  click('Review Changes');
  expect(screen.getByText(/change membership/)).toBeTruthy();
  fill(/YAML/, 'labels: {zone: east}\ntaints: []');
  const updated = {
    ...managed,
    metadata: { ...managed.metadata, labels: { owner: 'ops' } },
  } as unknown as ManagedCluster;
  view.rerender(<ClusterActions item={updated} disabled={false} />);
  expect(isDisabled('Review Changes')).toBe(true);
  expect(screen.getByText(/Changes since editing began/)).toBeTruthy();
  click('Keep draft and review against latest fields');
  expect((screen.getByRole('textbox', { name: /YAML/ }) as HTMLTextAreaElement).value).toContain(
    'zone: east'
  );
  click('Review Changes');
  expect(isDisabled('Confirm')).toBe(false);
  view.rerender(<ClusterActions item={managed} disabled={false} />);
  expect(isDisabled('Confirm')).toBe(true);
  click('Cancel');
  await waitFor(() => expect(isDisabled('Edit labels and taints')).toBe(false));
  expect(request).not.toHaveBeenCalled();
});

it('rejects empty work edits and duplicate or generated names before the hub request', () => {
  expect(validWorkDraft({ workload: { manifests: [] } })).toBe(false);
  render(<SpecEditor createWork item={managed} />);
  click('Create ManifestWork');
  fill(/ManifestWork Name/, 'settings');
  for (const yaml of [manifest + '\n---\n' + manifest, manifest + '\n  generateName: cfg-']) {
    fill(/Manifests/, yaml);
    click('Review Changes');
    expect(screen.queryByText('Confirm Creation')).toBeNull();
  }
  expect(request).not.toHaveBeenCalled();
});

it('previews webhook changes outside the patched path and excludes generated fields', () => {
  const original = {
    metadata: { ...managed.metadata, labels: { 'group/key': 'a' } },
    spec: { hubAcceptsClient: false },
  };
  const item = { ...managed, jsonData: original } as unknown as ManagedCluster;
  const write = fieldsRequest(item, [
    { op: 'add', path: '/metadata/labels/group~1key', value: 'b' },
  ]);
  const accepted = {
    metadata: { labels: { 'group/key': 'b' }, managedFields: [{}] },
    spec: original.spec,
    status: { phase: 'Ready' },
  };
  expect(admissionDiff(write, accepted)).toBeUndefined();
  const diff = admissionDiff(write, {
    ...accepted,
    spec: { ...accepted.spec, leaseDurationSeconds: 60 },
  });
  expect(diff.after).toContain('leaseDurationSeconds');
  expect(diff.after).not.toContain('managedFields');
  expect(original.metadata.labels['group/key']).toBe('a');
  const labels = { app: 'nginx' };
  const labelWrite = fieldsRequest(item, [{ op: 'add', path: '/metadata/labels', value: labels }]);
  const mutation = admissionDiff(labelWrite, {
    ...accepted,
    metadata: { labels: { ...labels, extra: 'injected' } },
  });
  expect(mutation.after).toContain('extra: injected');
  expect(mutation.after).not.toContain('nginx');
  expect(labels.app).toBe('nginx');
  const adjusted = admissionDiff(write, {
    ...accepted,
    metadata: { ...accepted.metadata, annotations: { policy: 'changed' } },
  });
  expect(adjusted.after).toContain('policy: changed');
  expect(adjusted.after).not.toContain('hubAcceptsClient');
});

it('dry-runs a replica set deletion and keeps checking generated works after the parent disappears', async () => {
  const replica = {
    cluster: hub,
    kind: 'ManifestWorkReplicaSet',
    metadata: { name: 'agent', namespace: 'team', uid: 'owner', resourceVersion: '8' },
    jsonData: { spec: {} },
    _class: () => ({
      apiVersion: 'work.open-cluster-management.io/v1alpha1',
      apiName: 'manifestworkreplicasets',
      isNamespaced: true,
    }),
  } as unknown as ManifestWorkReplicaSet;
  render(
    <DeleteResource item={replica} disabled={false}>
      <DeletionImpact hub={hub} removal={{ namespace: 'team', owners: ['agent'] }} />
    </DeleteResource>
  );
  click('Delete ManifestWorkReplicaSet');
  fill(/Type agent/, 'agent');
  click('Review Changes');
  request.mockResolvedValue({ status: 'Success' });
  click('Server-side dry run');
  await screen.findByText(/Server validation passed/);
  expect(sent(0)).toMatchObject({
    path: '/apis/work.open-cluster-management.io/v1alpha1/namespaces/team/manifestworkreplicasets/agent?dryRun=All',
    opts: { cluster: hub, method: 'DELETE' },
    body: { dryRun: ['All'], preconditions: { uid: 'owner', resourceVersion: '8' } },
  });
  click('Confirm');
  await screen.findByText('Deleted');
  expect(screen.getByText(/No visible works remain/)).toBeTruthy();
  expect(sent(1).body).not.toHaveProperty('dryRun');
});

it('requires an explicit binding subject before reviewing the ClusterPermission starter', () => {
  render(<CreateAccess type={ClusterPermission} owner={managed} />);
  click('Create ClusterPermission');
  fill(/^Name/, 'pod-reader');
  const starter = (screen.getByRole('textbox', { name: /YAML/ }) as HTMLTextAreaElement).value;
  click('Review Changes');
  expect(screen.getByText(/Specify the subject kind and name/)).toBeTruthy();
  fill(/YAML/, 'roles: [{namespace: default, rules: []}]');
  click('Review Changes');
  expect(screen.getByText(/Add a RoleBinding/)).toBeTruthy();
  fill(/YAML/, 'clusterRoleBindings: [{subjects: [{kind: ServiceAccount, name: viewer}]}]');
  click('Review Changes');
  expect(screen.getByText(/Specify the namespace of each ServiceAccount/)).toBeTruthy();
  fill(/YAML/, 'roleBindings: [{roleRef: {kind: Role}, subject: {kind: User, name: viewer}}]');
  click('Review Changes');
  expect(screen.getByText(/Specify either namespace or namespaceSelector/)).toBeTruthy();
  fill(/YAML/, starter.replace(/name: (?:''|"")/, 'name: pod-reader'));
  click('Review Changes');
  expect(screen.getByRole('button', { name: 'Confirm' })).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});

it('prevents invalid Exists tolerations reaching Placement review but accepts a wildcard', () => {
  render(<SpecEditor item={placement} />);
  click('Edit Spec');
  fill(/spec \(YAML\)/, 'tolerations: [{operator: Exists, value: gpu}]');
  click('Review Changes');
  expect(screen.getByText(/must have an empty value/)).toBeTruthy();
  fill(/spec \(YAML\)/, 'tolerations: [{operator: Equal}]');
  click('Review Changes');
  expect(screen.getByText(/without a key requires/)).toBeTruthy();
  fill(/spec \(YAML\)/, 'tolerations: [{operator: Exists}]');
  click('Review Changes');
  expect(screen.getByRole('button', { name: 'Confirm Update' })).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});

it('submits executor, retention and per-resource rules with the first Work, including dry run', async () => {
  const config = {
    resourceIdentifier: { resource: 'configmaps', name: 'example', namespace: 'ops' },
    updateStrategy: {
      type: 'ServerSideApply',
      serverSideApply: { fieldManager: 'work-agent-example' },
    },
    feedbackRules: [{ type: 'WellKnownStatus' }],
    conditionRules: [{ condition: 'Complete', type: 'WellKnownConditions' }],
  };
  const spec = {
    workload: {
      manifests: [
        { apiVersion: 'v1', kind: 'ConfigMap', metadata: { namespace: 'ops', name: 'example' } },
      ],
    },
    executor: {
      subject: { type: 'ServiceAccount', serviceAccount: { namespace: 'ops', name: 'writer' } },
    },
    deleteOption: { propagationPolicy: 'Orphan' },
    manifestConfigs: [config],
  };
  request.mockResolvedValueOnce({ spec }).mockResolvedValueOnce(managed).mockResolvedValueOnce({});
  render(<SpecEditor createWork item={managed} />);
  click('Create ManifestWork');
  fill(/ManifestWork Name/, 'config');
  fill(/Manifests/, JSON.stringify({ ...spec, executor: { subject: { type: 'ServiceAccount' } } }));
  click('Review Changes');
  expect(screen.queryByRole('button', { name: 'Confirm Creation' })).toBeNull();
  fill(/Manifests/, JSON.stringify(spec));
  click('Review Changes');
  expect(screen.getByText(/ServiceAccount ops\/writer/)).toBeTruthy();
  click('Server-side dry run');
  await screen.findByText(/Server validation passed/);
  expect(sent(0).body.spec).toEqual(spec);
  click('Confirm Creation');
  await screen.findByText(/Saved on the hub/);
  expect(sent(2).body).toEqual(sent(0).body);
});

it('blocks unsupported scheduler inputs while allowing a disabled prioritizer', () => {
  render(<SpecEditor item={placement} />);
  click('Edit Spec');
  const review = (scoreCoordinate: object, weight?: number) => {
    fill(
      /spec \(YAML\)/,
      JSON.stringify({ prioritizerPolicy: { configurations: [{ scoreCoordinate, weight }] } })
    );
    click('Review Changes');
  };
  review({ builtIn: 'Spread' });
  expect(screen.getByText(/Use Balance/)).toBeTruthy();
  review({ type: 'AddOn', addOn: { resourceName: 'cost' } });
  expect(screen.getByText(/both resourceName and scoreName/)).toBeTruthy();
  review({ builtIn: 'Steady' }, 11);
  expect(screen.getByText(/integer weight/)).toBeTruthy();
  review({ builtIn: 'Spread' }, 0);
  expect(screen.getByRole('button', { name: 'Confirm Update' })).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});

it('offers a ReplicaSet by default and removes its action when disabled on the source hub', () => {
  const gate = { feature: 'ManifestWorkReplicaSet', mode: 'Disable' };
  managers.mockReturnValue({
    items: [
      {
        cluster: hub,
        metadata: {},
        jsonData: { spec: { workConfiguration: { featureGates: [gate] } } },
      },
    ],
  });
  const view = render(<CreateDistribution placement={placement} />);
  expect(screen.queryByRole('button', { name: 'Create ManifestWorkReplicaSet' })).toBeNull();
  managers.mockReturnValue({ items: [{ cluster: hub, metadata: {}, jsonData: { spec: {} } }] });
  view.rerender(<CreateDistribution placement={placement} />);
  click('Create ManifestWorkReplicaSet');
  expect(screen.getByText(/Its default depends on the OCM version/)).toBeTruthy();
});

it('requires explicit confirmation to deliver a nested Work and permits extracting its spec', () => {
  render(<SpecEditor createWork item={managed} />);
  click('Create ManifestWork');
  fill(/ManifestWork Name/, 'settings');
  const spec = {
    workload: {
      manifests: [{ kind: 'ConfigMap', apiVersion: 'v1', metadata: { name: 'settings' } }],
    },
  };
  fill(
    /Manifests/,
    JSON.stringify({
      apiVersion: 'work.open-cluster-management.io/v1',
      kind: 'ManifestWork',
      metadata: { name: 'inner', namespace: 'west' },
      spec,
    })
  );
  click('Review Changes');
  expect(isDisabled('Confirm Creation')).toBe(true);
  expect(screen.getByText('west/inner')).toBeTruthy();
  click('Use the inner spec on the selected cluster');
  click('Review Changes');
  expect(isDisabled('Confirm Creation')).toBe(false);
  expect(screen.queryByText('west/inner')).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it('identifies conflicting config rows and rejects orphan rules for another target', () => {
  const id = { name: 'settings', namespace: 'ns', resource: 'configmaps' };
  const workload = {
    manifests: [
      { kind: 'ConfigMap', apiVersion: 'v1', metadata: { name: 'settings', namespace: 'ns' } },
    ],
  };
  const manifestConfigs = ['ReadOnly', 'Update'].map(type => ({
    resourceIdentifier: id,
    updateStrategy: { type },
  }));
  render(<SpecEditor createWork item={managed} />);
  click('Create ManifestWork');
  fill(/ManifestWork Name/, 'settings');
  fill(/Manifests/, JSON.stringify({ workload, manifestConfigs }));
  click('Review Changes');
  expect(
    screen.getByText(/manifestConfigs\[0\] .*manifestConfigs\[1\].*ReadOnly .*Update/)
  ).toBeTruthy();
  expect(validWorkDraft({ workload, deleteOption: { propagationPolicy: 'Unsupported' } })).toBe(
    false
  );
  const keep = (name: string) =>
    validWorkDraft({
      workload,
      deleteOption: {
        propagationPolicy: 'SelectivelyOrphan',
        selectivelyOrphans: { orphaningRules: [{ ...id, name }] },
      },
    });
  expect(keep('settings')).toBe(true);
  expect(keep('other')).toBe(false);
  expect(keep('sett*')).toBe(false);
  const accepts = (name: string) =>
    validWorkDraft({
      workload,
      manifestConfigs: [
        {
          resourceIdentifier: { ...id, namespace: 'n*', name },
          updateStrategy: { type: 'ReadOnly' },
        },
      ],
    });
  expect(accepts('s*t*ngs')).toBe(true);
  expect(accepts('sett*tings')).toBe(false);
  expect(accepts('sett.*')).toBe(false);
  expect(request).not.toHaveBeenCalled();
});

it('allows recovering a draft after conflict only for the same UID and requires a new review', () => {
  const view = render(<SpecEditor item={placement} />);
  click('Edit Spec');
  fill(/spec \(YAML\)/, 'numberOfClusters: 3');
  click('Review Changes');
  const changed = {
    ...placement,
    jsonData: { spec: { numberOfClusters: 5 } },
    metadata: { ...placement.metadata, resourceVersion: '12' },
  } as Placement;
  view.rerender(<SpecEditor item={changed} />);
  click('Keep draft and review against latest spec');
  expect(screen.queryByRole('button', { name: 'Confirm Update' })).toBeNull();
  expect((screen.getByLabelText(/spec \(YAML\)/) as HTMLTextAreaElement).value).toContain(
    'numberOfClusters: 3'
  );
  click('Review Changes');
  expect(isDisabled('Confirm Update')).toBe(false);
  view.rerender(
    <SpecEditor
      item={{ ...changed, metadata: { ...changed.metadata, uid: 'recreated' } } as Placement}
    />
  );
  expect(screen.queryByText('Keep draft and review against latest spec')).toBeNull();
  expect(request).not.toHaveBeenCalled();
});
