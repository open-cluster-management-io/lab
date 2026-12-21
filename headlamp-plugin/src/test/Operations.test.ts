import { expect, it, vi } from 'vitest';
import { configState, installationHealth, validInstallStrategy } from '../addons/configuration';
import { leaseTarget } from '../addons/Health';
import { discoveryMode, hostingWorks } from '../addons/Hosting';
import { installImpact } from '../addons/InstallImpact';
import { dependencyCycle, dependencyImpact } from '../addons/Lifecycle';
import { claimComparison, claimSelectorChanges } from '../clusters/claims';
import { cleanupResources } from '../clusters/ClusterDeletion';
import { clusterLabel, managerLabel } from '../clusters/clusterProfile';
import { identityControllers } from '../clusters/EphemeralIdentity';
import { clockDrift } from '../clusters/Health';
import { hubSettings } from '../clusters/HubDetails';
import {
  executorBindings,
  expandBindings,
  managedAccountNamespace,
  ownedPermissionWorks,
  permissionRows,
} from '../clusters/permissions';
import { permissionDraftProblem, permissionStatus } from '../clusters/permissionStatus';
import { deniedByHub } from '../clusters/registration';
import { manifestChanges } from '../common/ChangePreview';
import { accountDeadline, tokenFailure, tokenTiming } from '../common/Expiry';
import { automationProblem, validPlacementRefs, validWorkDraft } from '../common/SpecEditor';
import { agentComponents, agentContainers, serverOrigins } from '../managed/AgentSettings';
import { driftPaths, ignoredPaths, quantity } from '../managed/declaredFields';
import { evictionDeadline } from '../managed/Eviction';
import { milestones, selectedShard } from '../managed/Timeline';
import { appliedIdentity, workloadParent } from '../managed/workloads';
import { deletionImpact, removalStatus } from '../manifestwork/DeletionImpact';
import { executorFailures } from '../manifestwork/Executor';
import {
  deletionDeadline,
  manifestSeverity,
  replicaSetReport,
  reportedConditions,
  workCondition,
  workFeedbackFailures,
  workIssue,
  workState,
} from '../manifestwork/status';
import { missingPlacements, rolloutRows } from '../manifestworkreplicaset/Rollout';
import { addonConfigurationReferences, localReferences } from '../map/references';
import type { MapResource } from '../map/resources';
import {
  addonGroup,
  clusterGroup,
  placementLabel,
  policyGroup,
  statusOf,
  workGroup,
} from '../map/resources';
import { proxyConditions } from '../overview/ClusterProxy';
import { fleetDifferences, missingHub, spokeHub } from '../overview/FleetConfig';
import { boundSets, issuesCsv, placementProblems, policyProblems } from '../overview/FleetIssues';
import {
  appSetWork,
  deliveryStatus,
  generatorTargets,
  gitOpsProblems,
  pullTargetCheck,
  standalonePull,
} from '../overview/GitOps';
import { capacityTotals } from '../overview/Overview';
import { selectionImpact } from '../placements/ClusterImpact';
import { decisionGroups } from '../placements/DecisionGroups';
import { syncRows } from '../placements/DecisionSync';
import { scoreUpdateWindow } from '../placements/PlacementScores';
import { completeReports, decisionCoverage } from '../placements/reports';
import {
  eligibility,
  placementProblem,
  selectionChecks,
  targetsByPlacement,
} from '../placements/selection';
import { automationJobs } from '../policies/Automation';
import { dependencyRows } from '../policies/Dependencies';
import { distribution, enforcementChanges, policyDelta } from '../policies/distribution';
import type { ClusterPermission } from '../resources';
import type {
  AnsibleJob,
  Application,
  ApplicationSet,
  ClusterClaim,
  ClusterManagementAddOn,
  ClusterProperty,
  FleetHub,
  FleetSpoke,
  Klusterlet,
  ManagedCluster,
  ManagedClusterSet,
  ManagedClusterSetBinding,
  ManagedProxyConfiguration,
  ManagedServiceAccount,
  Policy,
  PolicyAutomation,
  PolicySet,
} from '../resources';
import type { Placement } from '../resources';
import type { ManagedClusterAddOn } from '../resources';
import type { ClusterProfile, SIGPlacementDecision } from '../resources';
import type { ManifestWork, ManifestWorkReplicaSet, PlacementDecision } from '../resources';

vi.mock('@kinvolk/headlamp-plugin/lib', () => ({
  K8s: {
    labelSelectorToQuery: () => '',
    cluster: { getAllowedNamespaces: () => [], KubeObject: class {} },
  },
}));
vi.mock('@kinvolk/headlamp-plugin/lib/components/common', () => ({}));

const metadata = { name: 'web', uid: 'uid', generation: 2 };
const conditions = ['Applied', 'Available'].map(type => ({
  type,
  status: 'True',
  observedGeneration: 2,
}));
it('waits for current work conditions and treats progressing and degraded as distinct states', () => {
  const resource = {
    cluster: 'hub',
    type: {
      group: workGroup,
      kind: 'ManifestWork',
      resource: 'manifestworks',
      apiVersion: 'v1',
      namespaced: true,
    },
    object: { metadata, status: { conditions } },
  };
  expect(statusOf(resource)).toBe('success');
  const report = (type: string, status: string, observedGeneration = 2) => ({
    ...resource,
    object: {
      metadata,
      status: {
        conditions: [
          { type, status, observedGeneration },
          ...conditions.filter(c => c.type !== type),
        ],
      },
    },
  });
  const stale = report('Applied', 'True', 1);
  expect(workState(stale.object)).toBe('Pending');
  expect(statusOf(stale)).toBe('warning');
  expect(statusOf(report('Progressing', 'True'))).toBe('warning');
  expect(statusOf(report('Degraded', 'True'))).toBe('error');
  expect(statusOf(report('Progressing', 'False'))).toBe('success');
});

it('explains an unhealthy work by its first current problem condition', () => {
  const work = (...reports: Array<[string, string, number?]>) => ({
    metadata,
    status: {
      conditions: reports.map(([type, status, observedGeneration = 2]) => ({
        type,
        status,
        observedGeneration,
      })),
    },
  });
  expect(workIssue(work(['Applied', 'True'], ['Available', 'True']))).toBeUndefined();
  expect(workIssue(work(['Degraded', 'True'], ['Applied', 'False']))?.type).toBe('Degraded');
  expect(workIssue(work(['Applied', 'False'], ['Progressing', 'True']))?.type).toBe('Applied');
  expect(workIssue(work(['Applied', 'True'], ['Progressing', 'True']))?.type).toBe('Progressing');
  expect(workIssue(work(['Degraded', 'True', 1]))).toBeUndefined();
});

it('omits OCM conversion placeholders from add-on links and installation sources', () => {
  const config = { group: addonGroup, resource: 'addontemplates' };
  const blank = { ...config, name: '__reserved_no_default__' };
  const template = { ...config, name: 'agent' };
  const defaultConfigs = [blank, template];
  expect(addonConfigurationReferences(defaultConfigs).map(r => r.name)).toEqual(['agent']);
  const installed = [{ metadata: { namespace: 'east' }, jsonData: {} }] as ManagedClusterAddOn[];
  expect(installImpact({ defaultConfigs }, installed, []).rows[0].sources).toEqual(['agent']);
});

it('does not combine a changed add-on hash with the applied revision', () => {
  const desiredConfig = { name: 'default', namespace: 'fleet', specHash: 'new' };
  const config = {
    group: addonGroup,
    resource: 'addondeploymentconfigs',
    desiredConfig,
    lastAppliedConfig: { ...desiredConfig, specHash: 'old' },
  };
  expect(configState(config)).toBe('Pending');
  expect(addonConfigurationReferences([config])[0].relation).toBe('Configuration update pending');
  expect(configState({ ...config, lastAppliedConfig: desiredConfig })).toBe('Applied');
  const refs = localReferences({
    cluster: 'hub',
    type: {
      kind: 'ClusterManagementAddOn',
      group: addonGroup,
      apiVersion: 'v1beta1',
      resource: 'clustermanagementaddons',
      namespaced: false,
    },
    object: {
      metadata,
      spec: { dependencies: [{ name: 'auth' }, { name: 'proxy', type: 'Optional' }] },
    },
  });
  expect(refs.map(r => r.relation)).toEqual(['Required dependency', 'Optional dependency']);
});

it('uses bound set membership, alternate predicates and expiry from the time of the taint', () => {
  const timeAdded = '2026-01-01T00:00:00Z';
  const member = {
    metadata: { ...metadata, labels: { [clusterGroup + '/clusterset']: 'prod' } },
    spec: { taints: [{ effect: 'NoSelect', key: 'gpu', timeAdded }] },
    status: { clusterClaims: [{ name: 'platform', value: 'aws' }] },
  };
  const selectors = [
    { labelSelector: { matchLabels: { region: 'east' } } },
    { claimSelector: { matchExpressions: [{ key: 'platform', operator: 'In', values: ['aws'] }] } },
  ];
  const spec = {
    predicates: selectors.map(requiredClusterSelector => ({ requiredClusterSelector })),
    tolerations: [{ key: 'gpu', operator: 'Exists', tolerationSeconds: 10 }],
  };
  const check = (seconds: number, selected?: boolean) =>
    selectionChecks(
      spec,
      member,
      [{ metadata: { uid: 'prod', name: 'prod' } }],
      new Set(['prod']),
      selected,
      Date.parse(timeAdded) + seconds * 1000
    );
  for (const rule of [
    { operator: 'Equal', key: '' },
    { operator: 'In', key: 'gpu' },
    { key: 'gpu', effect: 'NoSchedule' },
    { key: 'gpu', tolerationSeconds: 1.5 },
    { operator: 'Exists', key: 'gpu', value: 'invalid' },
  ]) {
    const invalid = selectionChecks(
      { tolerations: [rule] },
      member,
      [{ metadata: { uid: 'prod', name: 'prod' } }],
      new Set(['prod']),
      false,
      Date.parse(timeAdded)
    );
    expect(eligibility(invalid)).toBe('Unknown');
    expect(invalid.problem).toBeTruthy();
  }
  expect(check(9)).toMatchObject({ eligible: ['prod'], blocked: [], failures: [] });
  expect(check(10).blocked).toHaveLength(1);
  member.spec.taints[0].effect = 'NoSelectIfNew';
  expect(check(11, true).blocked).toEqual([]);
  expect(check(11, false).blocked).toHaveLength(1);
  expect(check(11).unknown).toHaveLength(1);
  Object.assign(member.metadata, { deletionTimestamp: timeAdded });
  expect(check(9).deleting).toBe(true);
});

it('identifies renamed or moved manifests without treating a version change as removal', () => {
  const spec = (version: string, namespace: string) => ({
    workload: {
      manifests: [
        { apiVersion: 'apps/' + version, kind: 'Deployment', metadata: { name: 'web', namespace } },
      ],
    },
  });
  expect(manifestChanges(spec('v1beta1', 'a'), spec('v1', 'a'))).toEqual({
    added: [],
    removed: [],
    readOnly: [],
  });
  expect(manifestChanges(spec('v1', 'a'), spec('v1', 'b'))).toEqual({
    added: ['apps/Deployment/b/web'],
    removed: ['apps/Deployment/a/web'],
    readOnly: [],
  });
});

it('separates canary groups, old templates and missing work for the same placement', () => {
  const owner = {
    jsonData: { spec: { manifestWorkTemplate: { workload: { manifests: [] } } } },
    placementRefs: [
      {
        name: 'app',
        rolloutStrategy: {
          type: 'Progressive',
          progressive: { mandatoryDecisionGroups: [{ groupIndex: 0 }] },
        },
      },
    ],
  } as unknown as ManifestWorkReplicaSet;
  const work = {
    metadata: { namespace: 'east', labels: { [workGroup + '/placementname']: 'app' } },
    jsonData: {
      spec: { workload: { manifests: [{ kind: 'Pod' }] } },
      metadata,
      status: { conditions },
    },
  } as unknown as ManifestWork;
  const decision = {
    metadata: {
      labels: { [placementLabel]: 'app', [clusterGroup + '/decision-group-index']: '0' },
    },
    decisions: [{ clusterName: 'east' }, { clusterName: 'west' }],
  } as unknown as PlacementDecision;
  const duplicate = (name: string, day: number, deleting = false) =>
    ({
      ...work,
      metadata: {
        ...work.metadata,
        name,
        creationTimestamp: '2026-01-0' + day + 'T00:00:00Z',
        deletionTimestamp: deleting ? '2026-01-05T00:00:00Z' : undefined,
      },
    } as ManifestWork);
  const older = duplicate('a', 2);
  const latest = duplicate('z', 3);
  const removing = duplicate('gone', 1, true);
  for (const works of [
    [older, latest, removing],
    [removing, latest, older],
    [older, duplicate('b', 2)],
  ]) {
    expect(rolloutRows(owner, works, [decision])[0].work).toBe(older);
  }
  expect(rolloutRows(owner, [removing], [decision])[0].work).toBeUndefined();
  const rows = rolloutRows(owner, [work], [decision]);
  expect(rows[0]).toMatchObject({
    clusterName: 'east',
    state: 'Pending',
    canary: true,
    different: true,
  });
  expect(rows[1].work).toBeUndefined();

  const config = {
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'env' },
    data: { toString: 'custom' },
  };
  const template = {
    workload: { manifests: [config] },
    manifestConfigs: [
      {
        resourceIdentifier: { resource: 'configmaps', name: 'env' },
        conditionRules: [{ type: 'CEL', condition: 'Available', celExpressions: ['true'] }],
        updateStrategy: {
          type: 'ServerSideApply',
          serverSideApply: { fieldManager: 'work-agent' },
        },
      },
    ],
  };
  owner.jsonData.spec.manifestWorkTemplate = template;
  work.jsonData.spec = structuredClone(template);
  const appliedConfig = work.jsonData.spec.manifestConfigs[0];
  Object.assign(appliedConfig.resourceIdentifier, { group: '', namespace: '' });
  Object.assign(appliedConfig.conditionRules[0], { message: '', messageExpression: '' });
  Object.assign(appliedConfig.updateStrategy.serverSideApply, { force: false });
  expect(rolloutRows(owner, [work], [decision])[0]).toMatchObject({
    different: false,
    state: 'Available',
  });
  appliedConfig.updateStrategy.serverSideApply.force = true;
  expect(rolloutRows(owner, [work], [decision])[0].different).toBe(true);
  appliedConfig.updateStrategy.serverSideApply.force = false;
  work.jsonData.spec.workload.manifests[0].data.empty = '';
  expect(rolloutRows(owner, [work], [decision])[0].different).toBe(true);
});

it('prefers plural RBAC subjects when both forms are present', () => {
  const rows = permissionRows(
    {
      clusterRoleBinding: { subject: { kind: 'User', name: 'unused' } },
      clusterRoleBindings: [
        {
          subject: { kind: 'User', name: 'unused' },
          subjects: [{ kind: 'ManagedServiceAccount', name: 'reader' }],
          roleRef: { kind: 'ClusterRole', name: 'view' },
        },
      ],
    },
    'grant'
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    name: 'grant',
    subjects: 'ManagedServiceAccount/reader',
    reference: 'ClusterRole/view',
  });
});

it('keeps completion terminal and handles zero TTL without assuming a deadline for malformed dates', () => {
  const complete = {
    type: 'Complete',
    status: 'True',
    lastTransitionTime: '2026-07-06T12:00:00Z',
    observedGeneration: 1,
  };
  const item = { metadata, status: { conditions: [complete, ...conditions] } };
  expect(workState(item)).toBe('Complete');
  expect(workIssue(item)).toBeUndefined();
  expect(deletionDeadline(item, 0)).toBe('2026-07-06T12:00:00.000Z');
  expect(deletionDeadline(item)).toBeUndefined();
  complete.lastTransitionTime = 'invalid';
  expect(deletionDeadline(item, 60)).toBeUndefined();
});

it('warns for unreported policies, configuration drift and delegated or unsupported scheduling', () => {
  function state(group: string, kind: string, status: object, spec = {}, annotations = {}) {
    return statusOf({
      cluster: 'hub',
      object: { metadata: { ...metadata, annotations }, spec, status },
      type: { group, kind, apiVersion: 'v1', resource: kind.toLowerCase() + 's', namespaced: true },
    });
  }
  for (const compliant of [undefined, 'Pending', 'Unknown'])
    expect(state(policyGroup, 'Policy', { compliant })).toBe('warning');
  expect(state(policyGroup, 'Policy', { compliant: 'NonCompliant' })).toBe('error');
  expect(state(policyGroup, 'Policy', { compliant: 'Compliant' })).toBe('success');
  const desiredConfig = { name: 'config', specHash: 'new' };
  expect(
    state(addonGroup, 'ManagedClusterAddOn', {
      conditions: [...conditions, { type: 'Progressing', status: 'False', reason: 'Failed' }],
    })
  ).toBe('error');
  expect(
    state(addonGroup, 'ManagedClusterAddOn', {
      conditions,
      configReferences: [
        { desiredConfig, lastAppliedConfig: { ...desiredConfig, specHash: 'old' } },
      ],
    })
  ).toBe('warning');
  expect(
    state(
      clusterGroup,
      'Placement',
      { conditions },
      {},
      { [clusterGroup + '/experimental-scheduling-disable']: 'true' }
    )
  ).toBe('warning');
  expect(
    state(clusterGroup, 'Placement', { conditions }, { spreadPolicy: { spreadConstraints: [{}] } })
  ).toBe('warning');
});

it('combines placement paths after exclusions and applies restricted overrides only to retained targets', () => {
  const binding = (
    name: string,
    placement: string,
    kind: string,
    subject: string,
    restricted = false
  ) => ({
    name,
    fields: {
      placementRef: { apiGroup: clusterGroup, kind: 'Placement', name: placement },
      subjects: [{ apiGroup: policyGroup, kind, name: subject }],
      ...(restricted
        ? { subFilter: 'restricted', bindingOverrides: { remediationAction: 'enforce' } }
        : {}),
    },
  });
  const rows = distribution(
    [
      binding('group', 'all', 'PolicySet', 'base'),
      binding('direct', 'east', 'Policy', 'guard'),
      binding('enforcement', 'canary', 'Policy', 'guard', true),
    ],
    [
      {
        name: 'base',
        spec: {
          policies: ['guard', 'audit'],
          exclusions: [{ policyName: 'guard', clusterNames: ['east', 'south'] }],
        },
      },
    ],
    new Map([
      ['all', new Set(['east', 'west', 'south'])],
      ['east', new Set(['east'])],
      ['canary', new Set(['south', 'east'])],
    ])
  );
  expect(rows[0]).toMatchObject({
    targets: ['west', 'east'],
    excluded: ['east', 'south'],
    retained: [{ name: 'east', bindings: ['direct'] }],
  });
  expect(rows[1].targets).toEqual(['east', 'west', 'south']);
  expect(rows[3].overrides).toEqual(['east']);
  const next = [binding('group', 'unobserved', 'Policy', 'guard')];
  const unknown = distribution(next, [], new Map());
  expect(policyDelta('guard', rows, unknown)).toBeUndefined();
  expect(policyDelta('guard', unknown, rows)).toBeUndefined();
  const empty = distribution(next, [], new Map([['unobserved', new Set<string>()]]));
  expect(policyDelta('guard', rows, empty)?.removed).toEqual(['west', 'east']);
});

it('keeps clusters needing CEL separate from known additions and removals', () => {
  const member = { metadata: { ...metadata, labels: { region: 'west' } } };
  const set = {
    metadata,
    spec: { clusterSelector: { selectorType: 'LabelSelector', labelSelector: {} } },
  };
  const result = (selector: object) =>
    eligibility(
      selectionChecks(
        { predicates: [{ requiredClusterSelector: selector }] },
        member,
        [set],
        new Set(['web']),
        false,
        0
      )
    );
  expect(result({ labelSelector: { matchLabels: { region: 'east' } } })).toBe('Excluded');
  expect(result({ celSelector: { celExpressions: ['true'] } })).toBe('Unknown');
  expect(result({ labelSelector: { matchLabels: { region: 'west' } } })).toBe('Candidate');
});

it('isolates work by placement and separates orphaned, shared and unshared objects', () => {
  const make = (name: string, placement: string, names: string[]) =>
    ({
      cluster: 'hub',
      metadata: {
        name,
        namespace: 'east',
        labels: { [workGroup + '/placementname']: placement },
        annotations: { [workGroup + '/manifestworkreplicaset-owner']: 'team/app' },
      },
      manifests: names.map(name => ({
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: { name, namespace: 'prod' },
      })),
      jsonData: {
        spec: {
          deleteOption: {
            propagationPolicy: 'SelectivelyOrphan',
            selectivelyOrphans: {
              orphaningRules: [
                { group: 'apps', resource: 'deployments', name: 'keep', namespace: 'prod' },
              ],
            },
          },
        },
        status: {
          resourceStatus: {
            manifests: [
              {
                resourceMeta: {
                  kind: 'Deployment',
                  group: 'apps',
                  resource: 'deployments',
                  name: 'keep',
                  namespace: 'prod',
                },
              },
            ],
          },
        },
      },
    } as unknown as ManifestWork);
  const a = make('a', 'one', ['keep', 'shared', 'delete']);
  const b = make('b', 'two', ['shared']);
  const removal = { namespace: 'team', owners: ['app'], clusters: ['east'], placements: ['one'] };
  expect([a, b, make('legacy', '', [])].map(w => removalStatus(w, removal))).toEqual([
    'removed',
    'other',
    'unknown',
  ]);
  expect(deletionImpact(a, [b]).map(r => r.state)).toEqual([
    'Retained by policy',
    'Also declared by',
    'May be deleted',
  ]);
  b.jsonData.spec.deleteOption.propagationPolicy = 'Orphan';
  expect(deletionImpact(a, [b])[1].state).toBe('May be deleted');
});

it('compares installed add-ons with namespaced placements, respecting placement order and local config', () => {
  const config = (name: string) => ({ resource: 'templates', group: 'test.io', name });
  const strategy = {
    type: 'Placements',
    placements: ['a', 'b'].map(namespace => ({
      namespace,
      name: 'all',
      configs: [config(namespace)],
    })),
  };
  const decisions = ['a', 'b'].map(namespace => ({
    metadata: { namespace, labels: { [placementLabel]: 'all' } },
    decisions: [{ clusterName: 'east' }, { clusterName: namespace }],
  })) as unknown as PlacementDecision[];
  const installed = ['a', 'west'].map(namespace => ({
    metadata: { namespace },
    jsonData: { spec: { configs: [config('local')] } },
  })) as Parameters<typeof installImpact>[1];
  const result = installImpact({ installStrategy: strategy }, installed, decisions);
  expect(result.rows).toMatchObject([
    { action: 'Keep', config: 'templates.test.io · local' },
    { action: 'Install' },
    { cluster: 'east', action: 'Install', placement: 'b/all', config: 'templates.test.io · b' },
    { action: 'Remove' },
  ]);
  expect(installImpact({}, installed, []).rows.every(r => r.action === 'Manual')).toBe(true);
  expect(
    installImpact({ installStrategy: strategy }, installed, decisions.slice(0, 1)).rows.map(
      r => r.action
    )
  ).toEqual(['Keep', 'Install', 'Unknown']);
});

it('uses the account creation time for TTL independently of token rotation', () => {
  const metadata = { creationTimestamp: '2026-05-04T00:00:00Z' };
  expect(accountDeadline({ metadata })).toBeUndefined();
  expect(accountDeadline({ metadata, spec: { ttlSecondsAfterCreation: 120 } })).toBe(
    '2026-05-04T00:02:00.000Z'
  );
});

it('distinguishes soak time from timeout and enforces zero tolerance for a mandatory group', () => {
  const strategy = {
    type: 'Progressive',
    progressive: {
      minSuccessTime: '1m30s',
      progressDeadline: '1m',
      maxFailures: '100%',
      mandatoryDecisionGroups: [{ groupIndex: 0 }],
    },
  };
  const rs = {
    jsonData: { spec: {} },
    placementRefs: [{ name: 'app', rolloutStrategy: strategy }],
  } as unknown as ManifestWorkReplicaSet;
  const decisions = ['east', 'west'].map((clusterName, i) => ({
    metadata: {
      labels: { [placementLabel]: 'app', [clusterGroup + '/decision-group-index']: String(i) },
    },
    decisions: [{ clusterName }],
  })) as unknown as PlacementDecision[];
  const progress = {
    type: 'Progressing',
    status: 'False',
    observedGeneration: 2,
    lastTransitionTime: '2026-05-04T00:00:00Z',
  };
  const work = {
    metadata: { namespace: 'east', labels: { [workGroup + '/placementname']: 'app' } },
    jsonData: { metadata, status: { conditions: [...conditions, progress] } },
  } as unknown as ManifestWork;
  const start = Date.parse(progress.lastTransitionTime);
  const rows = (seconds: number) => rolloutRows(rs, [work], decisions, start + 1000 * seconds);
  const all = {
    ...rs,
    placementRefs: [{ name: 'app', rolloutStrategy: { type: 'All', all: strategy.progressive } }],
  } as unknown as ManifestWorkReplicaSet;
  expect(rolloutRows(all, [work], decisions, start)[0].timing).toMatchObject({
    ready: true,
    until: undefined,
  });
  expect(rows(70)[0].timing.reason).toBe('Minimum success time until');
  expect(rows(70)[1].wait).toBe('Waiting for canary');
  expect(rows(90)[1].wait).toBe('');
  progress.status = 'True';
  expect(rolloutRows(all, [work], decisions, start + 60000)[0].timing.timeout).toBe(true);
  expect(rows(60)[0].timing.reason).toBe('Progress deadline exceeded');
  expect(rows(60)[1].wait).toBe('Canary failed');
  progress.observedGeneration = 1;
  expect(rows(90)[0].timing).toBeUndefined();
});

it('keeps address-only matches distinct from ownership and rejects a recreated workload', () => {
  const live = {
    uid: 'new',
    ownerReferences: [{ kind: 'AppliedManifestWork', apiVersion: workGroup + '/v1', uid: 'owner' }],
  };
  expect(appliedIdentity('old', live, 'owner')).toBe('replaced');
  expect(appliedIdentity(undefined, live, 'unrelated')).toBe('candidate');
  expect(appliedIdentity(undefined, live, 'owner')).toBe('verified');
  expect(appliedIdentity('new', { uid: 'new' }, 'owner')).toBe('verified');
  const job = { apiVersion: 'batch/v1', kind: 'Job', controller: true };
  expect(workloadParent('Pod', job)?.kind).toBe('Job');
  expect(workloadParent('Job', { ...job, kind: 'CronJob' })?.kind).toBe('CronJob');
  expect(workloadParent('Pod', { ...job, kind: 'CronJob' })).toBeFalsy();
  expect(workloadParent('Pod', { ...job, apiVersion: 'other.io/v1' })).toBeFalsy();
  expect(workloadParent('Pod', { ...job, controller: false })).toBeFalsy();
});

it('compares empty, changed and unreported claims on both sides', () => {
  const hub = {
    clusterClaims: [
      { name: 'a', value: '' },
      { name: 'b', value: '1' },
      { name: 'c', value: '2' },
    ],
  };
  const claims = ['a', 'b', 'd'].map(name => ({ metadata: { name }, claimValue: '' }));
  expect(
    claimComparison(
      hub as Parameters<typeof claimComparison>[0],
      claims as Parameters<typeof claimComparison>[1]
    ).map(r => r.state)
  ).toEqual(['In sync', 'Different', 'Hub only', 'Spoke only']);
});

it('uses per-group failure limits and keeps later groups waiting until earlier groups settle', () => {
  const rs = {
    jsonData: { spec: {} },
    placementRefs: [
      {
        name: 'app',
        rolloutStrategy: {
          type: 'ProgressivePerGroup',
          progressivePerGroup: { maxFailures: '50%' },
        },
      },
    ],
  } as unknown as ManifestWorkReplicaSet;
  const decisions = [['north'], ['east', 'west']].map((names, i) => ({
    metadata: {
      labels: { [placementLabel]: 'app', [clusterGroup + '/decision-group-index']: String(1 - i) },
    },
    decisions: names.map(clusterName => ({ clusterName })),
  })) as unknown as PlacementDecision[];
  const work = (namespace: string, failed: boolean) =>
    ({
      metadata: { namespace, labels: { [workGroup + '/placementname']: 'app' } },
      jsonData: {
        metadata,
        status: {
          conditions: [
            ...conditions,
            { type: 'Progressing', status: 'True', observedGeneration: 2 },
            { type: 'Degraded', status: failed ? 'True' : 'False', observedGeneration: 2 },
          ],
        },
      },
    } as unknown as ManifestWork);
  const check = (fail: boolean) =>
    rolloutRows(rs, [work('east', true), work('west', fail)], decisions);
  expect(check(false)[0].wait).toBe('Waiting for previous group');
  expect(check(true)[0].wait).toBe('Max failures exceeded');
  const grouped = rs.placementRefs[0].rolloutStrategy;
  grouped.progressivePerGroup.maxFailures = 0;
  const staged = rolloutRows(rs, [work('east', true)], decisions);
  expect(staged.filter(r => r.next).map(r => r.clusterName)).toEqual(['west']);
  expect(staged[0].wait).toBe('Max failures exceeded');
  grouped.type = 'Progressive';
  grouped.progressive = { maxConcurrency: 1 };
  const retry = work('east', false);
  retry.jsonData.status.conditions = [];
  expect(
    rolloutRows(rs, [work('west', true), retry], decisions).find(r => r.next)?.clusterName
  ).toBe('east');
  expect(rolloutRows(rs, [work('east', true)], decisions).some(r => r.next)).toBe(false);
});

it('excludes ReadOnly observations from both deletion risk and retention by a sibling', () => {
  const make = (name: string, readOnly: boolean) =>
    ({
      cluster: 'hub',
      metadata: { name, namespace: 'east' },
      manifests: [
        { kind: 'ConfigMap', apiVersion: 'v1', metadata: { name: 'env', namespace: 'prod' } },
      ],
      jsonData: {
        spec: {
          manifestConfigs: readOnly
            ? [
                {
                  resourceIdentifier: { resource: 'configmaps', name: 'env', namespace: 'prod' },
                  updateStrategy: { type: 'ReadOnly' },
                },
              ]
            : [],
        },
        status: {
          resourceStatus: {
            manifests: [
              {
                resourceMeta: {
                  kind: 'ConfigMap',
                  name: 'env',
                  namespace: 'prod',
                  resource: 'configmaps',
                },
              },
            ],
          },
        },
      },
    } as unknown as ManifestWork);
  const observer = make('watch', true);
  expect(deletionImpact(observer, [])[0].state).toBe('Read-only resource');
  const patterned = make('patterned', true);
  const config = patterned.jsonData.spec.manifestConfigs[0];
  const resourceIdentifier = { ...config.resourceIdentifier, name: 'e*', namespace: 'p*d' };
  patterned.jsonData.spec.manifestConfigs = [
    { resourceIdentifier, feedbackRules: [{ type: 'WellKnownStatus' }] },
    { ...config, resourceIdentifier: { ...resourceIdentifier, name: '*' } },
  ];
  expect(deletionImpact(patterned, [])[0].state).toBe('Read-only resource');
  patterned.jsonData.spec.manifestConfigs.unshift({
    resourceIdentifier: config.resourceIdentifier,
    updateStrategy: { type: 'Update' },
  });
  expect(deletionImpact(patterned, [])[0].state).toBe('May be deleted');
  const before = { ...observer.jsonData.spec, workload: { manifests: observer.manifests } };
  expect(
    manifestChanges(before, { workload: { manifests: [] } }, observer.jsonData.status)
  ).toMatchObject({ removed: [], readOnly: ['core/ConfigMap/prod/env'] });
  expect(deletionImpact(make('manage', false), [observer])[0].state).toBe('May be deleted');
});
it('waits for every decision shard and keeps restricted installations unknown', () => {
  const metadata = { namespace: 'team', labels: { [placementLabel]: 'app' } };
  const ready = { metadata, decisions: [{ clusterName: 'east' }] };
  const pending = { metadata };
  const spec = {
    installStrategy: { type: 'Placements', placements: [{ name: 'app', namespace: 'team' }] },
  };
  const impact = (rows: unknown[], allowed: string[] = []) =>
    installImpact(spec, [], rows as PlacementDecision[], allowed);
  expect(targetsByPlacement([pending, ready]).has('app')).toBe(false);
  expect(targetsByPlacement([ready, pending]).has('app')).toBe(false);
  expect(targetsByPlacement([{ metadata, decisions: [] }]).get('app')).toEqual(new Set());
  expect(impact([ready, pending]).missing).toEqual(['team/app']);
  expect(impact([ready], ['team', 'west']).rows[0].action).toBe('Unknown');
  expect(impact([ready], ['east']).rows[0].action).toBe('Install');
  expect(
    validInstallStrategy({ installStrategy: { type: 'Placements', placements: { name: 'app' } } })
  ).toBe(false);
  expect(validInstallStrategy(spec)).toBe(true);
});
it('shows failed install stages even when the previous agent is still available', () => {
  for (const type of [
    'HostingClusterValidity',
    'RegistrationApplied',
    'ManifestApplied',
    'HostingManifestApplied',
    'HookManifestCompleted',
  ]) {
    const failure = { type, status: 'False', reason: 'failed' };
    expect(installationHealth({ conditions: [...conditions, failure] })).toMatchObject({
      state: 'Installation issue',
      reason: failure,
    });
  }
});
it('limits reverse dependencies to the affected cluster and stops at optional dependencies and cycles', () => {
  const defs = [
    ['base', 'b'],
    ['a', 'base'],
    ['b', 'a'],
    ['c', 'base', 'Optional'],
    ['d', 'c'],
  ].map(([name, ref, type]) => ({
    metadata: { name },
    jsonData: { spec: { dependencies: [{ name: ref, type }] } },
  }));
  const items = ['a', 'b', 'c', 'd'].map(name => ({ metadata: { namespace: 'east', name } }));
  items.push({ metadata: { name: 'b', namespace: 'west' } });
  expect(
    dependencyImpact(
      'base',
      defs as Parameters<typeof dependencyImpact>[1],
      items as Parameters<typeof dependencyImpact>[2]
    ).map(r => r.cluster + '/' + r.addon)
  ).toEqual(['east/a', 'east/c', 'east/b']);
});

it('compares declared fields by container name without exposing values or reporting extra server fields', () => {
  const desired = {
    metadata: { labels: { team: 'web' }, creationTimestamp: null },
    spec: { containers: [{ name: 'app', image: 'old', env: [{ name: 'ENV', value: 'private' }] }] },
    status: { ready: false },
  };
  const actual = {
    metadata: { labels: { team: 'web', server: 'added' }, uid: 'uid' },
    spec: {
      replicas: 3,
      containers: [
        { name: 'sidecar' },
        { name: 'app', image: 'new', env: [{ name: 'ENV', value: 'changed' }] },
      ],
    },
    status: { ready: true },
  };
  expect(driftPaths(desired, actual)).toEqual([
    '/spec/containers/0/image',
    '/spec/containers/0/env/0/value',
  ]);
});
it('honors ignored paths and declines to guess at complex expressions', () => {
  const strategy = {
    type: 'ServerSideApply',
    serverSideApply: {
      ignoreFields: [
        { jsonPaths: ['.spec.replicas'], jsonPointers: ['/metadata/annotations/a~1b'] },
      ],
    },
  };
  const desired = {
    spec: { replicas: 1, enabled: false },
    metadata: { annotations: { 'a/b': 'on' } },
  };
  const live = {
    spec: { replicas: 2, enabled: true },
    metadata: { annotations: { 'a/b': 'off' } },
  };
  expect(driftPaths(desired, live, ignoredPaths(strategy))).toEqual(['/spec/enabled']);
  strategy.serverSideApply.ignoreFields[0].jsonPaths = ['.spec.containers[*]'];
  expect(ignoredPaths(strategy)).toBeUndefined();
});

it('derives eviction time from the agent grace interval and recognizes the disabled limit', () => {
  const start = '2026-01-01T00:00:00Z';
  const due = Date.parse(start) + 5400000;
  expect(evictionDeadline(start, '1h30m0s', due - 1)).toEqual({
    state: 'Eviction due',
    date: new Date(due).toISOString(),
  });
  expect(evictionDeadline(start, '1h30m0s', due).state).toBe('Grace period elapsed');
  expect(evictionDeadline(start, '876000h', due).state).toBe('Eviction disabled');
  expect(evictionDeadline(start, 'invalid', due).state).toBe('Unknown');
  expect(evictionDeadline(undefined, '1h', due)).toBeUndefined();
});
it('distinguishes a stale decision owner, missing profile and unsynchronized selections', () => {
  const labels = {
    [managerLabel]: 'open-cluster-management',
    'multicluster.x-k8s.io/decision-key': 'app',
    'multicluster.x-k8s.io/placement-key': 'app',
  };
  const source = {
    metadata: { name: 'app-1', namespace: 'team', uid: 'owner' },
    decisions: [{ clusterName: 'east', reason: 'selected' }],
  } as PlacementDecision;
  const mirror = {
    metadata: {
      name: 'app-1',
      namespace: 'team',
      labels,
      ownerReferences: [{ uid: 'owner', controller: true }],
    },
    jsonData: {
      schedulerName: 'open-cluster-management',
      decisions: [{ clusterProfileRef: { name: 'east' }, reason: 'selected' }],
    },
  } as unknown as SIGPlacementDecision;
  const profile = {
    metadata: { name: 'east', labels: { ...labels, [clusterLabel]: 'east' } },
  } as unknown as ClusterProfile;
  const states = (profiles?: ClusterProfile[]) =>
    syncRows('app', [source], [mirror], profiles).map(r => r.state);
  expect(states([profile])).toEqual(['In sync']);
  expect(states()).toEqual(['Profile not verified']);
  expect(states([])).toEqual(['ClusterProfile missing']);
  mirror.jsonData.decisions[0].clusterProfileRef.name = 'other';
  expect(states([profile])).toEqual(['Only in SIG decision', 'Only in OCM decision']);
  mirror.metadata.ownerReferences[0].uid = 'previous';
  expect(states([profile])).toEqual(['Different scheduler or owner']);
});

it('counts canaries toward the Progressive failure allowance and reserves concurrency for in-flight work', () => {
  const config = {
    maxFailures: '50%',
    maxConcurrency: 1,
    mandatoryDecisionGroups: [{ groupIndex: 0 }],
  };
  const rs = {
    jsonData: { spec: {} },
    placementRefs: [{ name: 'app', rolloutStrategy: { type: 'Progressive', progressive: config } }],
  } as unknown as ManifestWorkReplicaSet;
  const targets = ['canary', 'west', 'east'];
  const decisions = targets.map((clusterName, i) => ({
    metadata: {
      labels: { [placementLabel]: 'app', [clusterGroup + '/decision-group-index']: i ? '1' : '0' },
    },
    decisions: [{ clusterName }],
  })) as unknown as PlacementDecision[];
  const works = targets.map((namespace, i) => ({
    metadata: { namespace, labels: { [workGroup + '/placementname']: 'app' } },
    jsonData: {
      metadata,
      status: {
        conditions: [
          ...conditions,
          ...['Progressing', 'Degraded'].map(type => ({
            type,
            status: i ? 'True' : 'False',
            observedGeneration: 2,
          })),
        ],
      },
    },
  })) as unknown as ManifestWork[];
  const rows = rolloutRows(rs, works, decisions);
  expect(rows[1].wait).not.toBe('Max failures exceeded');
  expect(rows[1].remainingFailures).toBe(0);
  expect(rolloutRows(rs, works.slice(0, 2), decisions)[2].wait).toBe('Waiting for concurrency');
  const next = rolloutRows(rs, works.slice(0, 1), decisions);
  expect(next[2].next).toBe(true);
  expect(next[1].wait).toBe('Waiting for concurrency');
  const hidden = rolloutRows(rs, works.slice(0, 1), decisions, Date.now(), ['canary', 'west']);
  expect(hidden.every(r => !r.next && r.remainingFailures === undefined)).toBe(true);
  config.mandatoryDecisionGroups = [{ groupIndex: 1 }, { groupIndex: 0 }];
  const stages = rolloutRows(rs, [], decisions);
  expect(stages[0]).toMatchObject({ canaryOrder: 1, next: true });
  expect(stages[1]).toMatchObject({ canaryOrder: 2, wait: 'Waiting for canary' });
});

it('drops stale per-resource rule results but keeps generation-less availability', () => {
  const applied = { type: 'Applied', status: 'True', observedGeneration: 2 };
  const available = { type: 'Available', status: 'True' };
  const old = { type: 'Degraded', status: 'True', observedGeneration: 1 };
  expect(reportedConditions(2, [applied, available, old])).toEqual([applied, available]);
});
it('distinguishes an unfinished hook from a failed hook being retried', () => {
  const state = (reason: string) =>
    installationHealth({ conditions: [{ type: 'HookManifestCompleted', status: 'False', reason }] })
      .state;
  expect(state('HookManifestIsNotCompleted')).toBe('Waiting for pre-delete hook');
  expect(state('HookManifestFailedRetrying')).toBe('Retrying failed pre-delete hook');
});
it('keeps hub changes visible for conditionally ignored server-side apply paths', () => {
  const strategy = {
    type: 'ServerSideApply',
    serverSideApply: {
      ignoreFields: [
        { condition: 'OnSpokePresent', jsonPaths: ['.spec.paused'] },
        { condition: 'OnSpokeChange', jsonPointers: ['/spec/replicas'] },
      ],
    },
  };
  expect(
    driftPaths(
      { spec: { replicas: 4, paused: false } },
      { spec: { replicas: 1, paused: true } },
      ignoredPaths(strategy)
    )
  ).toEqual(['/spec/replicas']);
});

it('reads the add-on lease on the hosting cluster and skips customized checks', () => {
  const target = (mode: string, namespace?: string) =>
    leaseTarget({
      metadata: {
        namespace: 'east',
        name: 'proxy',
        annotations: {
          [addonGroup + '/hosting-cluster-name']: 'infra',
          [addonGroup + '/v1alpha1-install-namespace']: 'legacy',
        },
      },
      jsonData: { status: { healthCheck: { mode }, namespace } },
    } as unknown as ManagedClusterAddOn);
  expect(target('Lease', 'agents')).toEqual({
    name: 'proxy',
    namespace: 'agents',
    cluster: 'infra',
  });
  expect(target('Lease').namespace).toBe('legacy');
  expect(target('Customized')).toBeUndefined();
});

it('splits ordered selector groups by the rounded percentage of all selected clusters', () => {
  const members = ['b', 'a', 'c', 'd', 'e'].map(name => ({
    metadata: { name, uid: name, labels: { tier: name === 'e' ? 'other' : 'app' } },
    status: { clusterClaims: [{ name: 'zone', value: name === 'd' ? 'west' : 'east' }] },
  }));
  const spec = {
    sortBy: 'Score',
    decisionStrategy: {
      groupStrategy: {
        clustersPerDecisionGroup: '25%',
        decisionGroups: [
          {
            groupName: 'first',
            groupClusterSelector: {
              labelSelector: { matchLabels: { tier: 'app' } },
              claimSelector: {
                matchExpressions: [{ key: 'zone', operator: 'In', values: ['east'] }],
              },
            },
          },
          {
            groupName: 'second',
            groupClusterSelector: { labelSelector: { matchLabels: { tier: 'app' } } },
          },
        ],
      },
    },
  };
  const result = decisionGroups(
    spec,
    members,
    new Map([
      ['a', 1],
      ['b', 1],
      ['c', 3],
      ['d', 0],
      ['e', 1],
    ])
  );
  expect(result.groups.map(g => [g.name, g.clusters])).toEqual([
    ['first', ['c', 'a']],
    ['first', ['b']],
    ['second', ['d']],
    ['', ['e']],
  ]);
  expect(decisionGroups(spec, members).byScore).toBe(false);
  expect(
    decisionGroups(
      { ...spec, decisionStrategy: { groupStrategy: { clustersPerDecisionGroup: '0%' } } },
      members
    )
  ).toBeUndefined();
});

it('does not predict removals from a partial or overlapping decision set', () => {
  const first = {
    metadata: { name: 'app-1', namespace: 'ns', labels: { [placementLabel]: 'app' } },
    decisions: [{ clusterName: 'east' }],
  };
  const second = {
    ...first,
    metadata: { ...first.metadata, name: 'app-2' },
    decisions: [{ clusterName: 'west' }],
  };
  const owner = {
    metadata: { name: 'app', namespace: 'ns' },
    jsonData: {
      status: {
        numberOfSelectedClusters: 2,
        decisionGroups: [{ decisions: ['app-1', 'app-2'], clusterCount: 2 }],
      },
    },
  };
  const estimate = (items: unknown[]) =>
    installImpact(
      { installStrategy: { type: 'Placements', placements: [{ name: 'app', namespace: 'ns' }] } },
      [{ metadata: { namespace: 'west' }, jsonData: {} }] as ManagedClusterAddOn[],
      completeReports([owner] as unknown as Placement[], items as PlacementDecision[])
    ).rows.find(r => r.cluster === 'west').action;
  expect(estimate([first])).toBe('Unknown');
  expect(estimate([first, { ...second, decisions: first.decisions }])).toBe('Unknown');
  expect(estimate([first, second])).toBe('Keep');
});
it('queues template changes together with new clusters and retries an unobserved current work first', () => {
  const spec = (name: string) => ({
    workload: { manifests: [{ kind: 'ConfigMap', apiVersion: 'v1', metadata: { name } }] },
  });
  const owner = {
    placementRefs: [
      { name: 'app', rolloutStrategy: { type: 'Progressive', progressive: { maxConcurrency: 1 } } },
    ],
    jsonData: { spec: { manifestWorkTemplate: spec('new') } },
  } as unknown as ManifestWorkReplicaSet;
  const work = (name: string) =>
    ({
      metadata: {
        name: 'example',
        namespace: 'z',
        labels: { 'work.open-cluster-management.io/placementname': 'app' },
      },
      jsonData: { spec: spec(name) },
    } as unknown as ManifestWork);
  const decisions = [
    {
      metadata: {
        labels: { [placementLabel]: 'app', [clusterGroup + '/decision-group-index']: '0' },
      },
      decisions: [{ clusterName: 'a' }, { clusterName: 'z' }],
    },
  ] as PlacementDecision[];
  const next = (name: string) =>
    rolloutRows(owner, [work(name)], decisions)
      .filter(r => r.next)
      .map(r => r.clusterName);
  expect(next('old')).toEqual(['a']);
  expect(next('new')).toEqual(['z']);
});
it('recognizes a missing emptyDir even when its declaration has no children', () => {
  expect(
    driftPaths(
      { spec: { volumes: [{ name: 'cache', emptyDir: {} }] } },
      { spec: { volumes: [{ name: 'cache', configMap: { name: 'foo' } }] } }
    )
  ).toEqual(['/spec/volumes/0/emptyDir']);
  expect(
    driftPaths({ spec: { emptyDir: {} } }, { spec: { emptyDir: { sizeLimit: '1Gi' } } })
  ).toEqual([]);
});
it('treats omitted zero scores in a scored report differently from an unscored placement', () => {
  const members = ['a', 'z'].map(name => ({ metadata: { name, uid: name } }));
  const grouped = (scores: Map<string, number>) =>
    decisionGroups({ sortBy: 'Score' }, members, scores);
  expect(
    grouped(
      new Map([
        ['a', undefined],
        ['z', 4],
      ])
    ).groups[0].clusters
  ).toEqual(['z', 'a']);
  expect(grouped(new Map([['z', 4]])).byScore).toBe(false);
});

it('estimates withdrawals only when the edited cluster loses every matching bound set', () => {
  const owner = { metadata: { name: 'web', namespace: 'ns' }, jsonData: { spec: {} } } as Placement;
  const report = {
    metadata: { name: 'pd', namespace: 'ns', labels: { [placementLabel]: 'web' } },
    decisions: [{ clusterName: 'east' }],
  } as unknown as PlacementDecision;
  const labels = { [clusterGroup + '/clusterset']: 'red', region: 'us' };
  const east = { metadata: { name: 'east', uid: 'east', labels } };
  const red = { metadata: { name: 'red', uid: 'set' } };
  const us = {
    metadata: { name: 'us', uid: 'global' },
    spec: {
      clusterSelector: {
        selectorType: 'LabelSelector',
        labelSelector: { matchLabels: { region: 'us' } },
      },
    },
  };
  const bound = ['red', 'us'].map(name => ({
    metadata: { name, namespace: 'ns' },
  })) as ManagedClusterSetBinding[];
  const review = (change: Parameters<typeof selectionImpact>[0], bindings = bound) =>
    selectionImpact(change, [owner], [report], [east], [red, us], bindings, 0)[0].leaving;
  expect(review({ member: 'east', labels: { region: 'us' } })).toEqual([]);
  expect(review({ member: 'east', labels: { region: 'eu' } })).toEqual(['east']);
  expect(
    review({ member: 'east', labels, taints: [{ key: 'maintenance', effect: 'NoSelect' }] })
  ).toEqual(['east']);
  expect(review({ set: 'red' })).toEqual([]);
  expect(review({ set: 'red' }, bound.slice(0, 1))).toEqual(['east']);
  expect(review({ binding: 'red', namespace: 'ns', bind: false }, bound.slice(0, 1))).toEqual([
    'east',
  ]);
  expect(review({ binding: 'red', namespace: 'other', bind: false }, bound.slice(0, 1))).toEqual(
    []
  );
  const move = { member: 'east', labels: { region: 'eu' } };
  const west = { metadata: { name: 'west', uid: 'west', labels } };
  owner.jsonData.spec = { numberOfClusters: 1, prioritizerPolicy: { mode: '' } };
  expect(selectionImpact(move, [owner], [report], [east, west], [red], bound, 0)[0]).toMatchObject({
    leaving: ['east'],
    uncertain: ['west'],
  });
  const seated = {
    ...report,
    decisions: [{ clusterName: 'east' }, { clusterName: 'west' }],
  } as unknown as PlacementDecision;
  const standby = ['north', 'south'].map(name => ({ metadata: { name, uid: name, labels } }));
  owner.jsonData.spec = { numberOfClusters: 2 };
  expect(
    selectionImpact(move, [owner], [seated], [east, west, ...standby], [red], bound, 0)[0]
  ).toMatchObject({
    leaving: ['east'],
    uncertain: ['north', 'south'],
  });
  owner.jsonData.spec = {
    predicates: [{ requiredClusterSelector: { celSelector: { celExpressions: ['true'] } } }],
  };
  expect(
    selectionImpact(
      { member: 'east', labels: { ...labels, region: 'eu' } },
      [owner],
      [report],
      [east],
      [red],
      bound,
      0
    )[0].uncertain
  ).toEqual(['east']);
  owner.jsonData.spec = {
    predicates: [{ requiredClusterSelector: { labelSelector: { matchLabels: { region: 'eu' } } } }],
  };
  owner.jsonData.status = { numberOfSelectedClusters: 0 };
  expect(
    selectionImpact(
      { member: 'east', labels: { ...labels, region: 'eu' } },
      [owner],
      [],
      [east],
      [red],
      bound,
      0
    )[0]
  ).toMatchObject({ unknown: false, entering: ['east'] });
  owner.jsonData.spec = { tolerations: [{ operator: 'Exists', value: 'invalid' }] };
  expect(
    selectionImpact({ set: 'red' }, [owner], [report], [east], [red, us], bound, 0)[0].unknown
  ).toBe(true);
});
it('compares effective enforcement even when no cluster leaves distribution', () => {
  const decisions = new Map([
    ['main', new Set(['east', 'west'])],
    ['limited', new Set(['west'])],
  ]);
  function link(name: string, restricted = false) {
    return {
      name,
      fields: {
        placementRef: { kind: 'Placement', apiGroup: clusterGroup, name },
        subjects: [{ kind: 'Policy', apiGroup: policyGroup, name: 'guard' }],
        ...(restricted
          ? { bindingOverrides: { remediationAction: 'enforce' }, subFilter: 'restricted' }
          : {}),
      },
    };
  }
  const before = distribution([link('main')], [], decisions);
  const after = distribution([link('main'), link('limited', true)], [], decisions);
  const disabled = distribution(
    [link('main'), link('limited', true)],
    [],
    decisions,
    new Set(['guard'])
  );
  expect(disabled.every(route => !route.overrides.length && !route.targets.length)).toBe(true);
  expect(policyDelta('guard', after, disabled)?.removed.sort()).toEqual(['east', 'west']);
  expect(policyDelta('guard', disabled, after)?.added.sort()).toEqual(['east', 'west']);
  const inform = { remediationAction: 'inform' };
  expect(enforcementChanges('guard', before, after, inform, inform)).toEqual([
    { policy: 'guard', cluster: 'west', from: 'inform', to: 'enforce' },
  ]);
  expect(
    enforcementChanges('guard', after, after, inform, { remediationAction: 'enforce' }).map(
      c => c.cluster
    )
  ).toEqual(['east']);
  expect(
    enforcementChanges('guard', before, after, { disabled: true }, { disabled: true })
  ).toEqual([]);
});
it('distinguishes missing bindings from incomplete or delegated scheduling reports', () => {
  const p = {
    metadata: { name: 'app' },
    jsonData: {
      spec: { clusterSets: ['blue'] },
      status: {
        conditions: [{ type: 'PlacementMisconfigured', status: 'True', message: 'invalid score' }],
      },
    },
  } as unknown as Placement;
  expect(placementProblems(p).map(r => r.reason)).toEqual(['invalid score']);
  expect(placementProblems(p, new Set(['red'])).map(r => r.state)).toContain(
    'No matching cluster set binding'
  );
  p.metadata.annotations = { [clusterGroup + '/experimental-scheduling-disable']: 'true' };
  expect(placementProblems(p, new Set())).toEqual([]);
});
it('resolves a FleetConfig hub by connection, namespace and name', () => {
  const spoke = {
    cluster: 'second',
    jsonData: { spec: { hubRef: { name: 'control', namespace: 'infra' } } },
  } as FleetSpoke;
  const hubs = ['first', 'second', 'second'].map((cluster, i) => ({
    cluster,
    metadata: { name: 'control', namespace: i === 1 ? 'other' : 'infra' },
  })) as FleetHub[];
  expect(spokeHub(spoke, hubs)).toBe(hubs[2]);
  expect(spokeHub(spoke, hubs.slice(0, 2))).toBeUndefined();
});
it('traces only the applications owned by this ApplicationSet and its annotated Works', () => {
  const set = {
    cluster: 'hub',
    metadata: { uid: 'current', namespace: 'team', name: 'checkout' },
  } as ApplicationSet;
  const app = (uid: string, name: string) =>
    ({
      cluster: 'hub',
      metadata: {
        namespace: 'team',
        name,
        ownerReferences: [
          { apiVersion: 'argoproj.io/v1alpha1', controller: true, uid, kind: 'ApplicationSet' },
        ],
      },
      jsonData: { spec: { destination: { name: 'east' } } },
    } as unknown as Application);
  const matching = app('current', 'web');
  matching.metadata.uid = 'abcde-123';
  matching.metadata.labels = {
    'apps.open-cluster-management.io/pull-to-ocm-managed-cluster': 'true',
  };
  matching.metadata.annotations = { 'apps.open-cluster-management.io/ocm-managed-cluster': 'west' };
  const works = ['other', 'hub'].map(cluster => ({
    cluster,
    metadata: {
      namespace: 'west',
      name: 'web-abcde',
      annotations: {
        'apps.open-cluster-management.io/hub-application-name': 'web',
        'apps.open-cluster-management.io/hub-application-namespace': 'team',
      },
    },
  })) as unknown as ManifestWork[];
  expect(appSetWork(set, [app('old', 'web'), matching, app('current', 'api')], works)).toEqual([
    { app: matching, work: works[1], cluster: 'west' },
    {
      app: expect.objectContaining({ metadata: expect.objectContaining({ name: 'api' }) }),
      cluster: 'east',
    },
  ]);
});

it('detects reordering of declared init containers and variables without flagging injections', () => {
  const initContainers = [{ name: 'prepare' }, { name: 'import' }];
  const env = [
    { name: 'HOST', value: 'api' },
    { name: 'URL', value: 'https://$(HOST)' },
  ];
  const desired = { spec: { initContainers, env } };
  expect(
    driftPaths(desired, {
      spec: { initContainers: [{ name: 'injected' }, ...initContainers], env },
    })
  ).toEqual([]);
  expect(
    driftPaths(desired, {
      spec: { initContainers: [...initContainers].reverse(), env: [...env].reverse() },
    })
  ).toEqual(['/spec/initContainers', '/spec/env']);
});

it('uses fresh application feedback for pull, isolating same-name apps on other connections', () => {
  const key = 'apps.open-cluster-management.io/';
  const app = {
    cluster: 'hub',
    metadata: {
      namespace: 'team',
      name: 'demo',
      uid: '12345-678',
      labels: { [key + 'pull-to-ocm-managed-cluster']: 'true' },
      annotations: { [key + 'ocm-managed-cluster']: 'east' },
    },
    jsonData: { status: { health: { status: 'Healthy' }, sync: { revision: 'hub' } } },
  } as unknown as Application;
  const feedback = { type: 'StatusFeedbackSynced', status: 'True', observedGeneration: 2 };
  const manifest = {
    resourceMeta: { kind: 'Application', group: 'argoproj.io', name: 'demo', namespace: 'team' },
    conditions: [...conditions, feedback],
    statusFeedback: {
      values: Object.entries({
        syncStatus: 'OutOfSync',
        healthStatus: 'Degraded',
        syncRevision: 'spoke',
        operationStatePhase: 'Failed',
      }).map(([name, string]) => ({ name, fieldValue: { string } })),
    },
  };
  const work = {
    cluster: 'hub',
    metadata: {
      namespace: 'east',
      name: 'demo-12345',
      annotations: {
        [key + 'hub-application-name']: 'demo',
        [key + 'hub-application-namespace']: 'team',
      },
    },
    jsonData: { metadata, status: { resourceStatus: { manifests: [manifest] } } },
  } as unknown as ManifestWork;
  const rows = standalonePull([app], [work, { ...work, cluster: 'other' } as ManifestWork]);
  expect(rows).toEqual([{ app, work, cluster: 'east' }]);
  expect(deliveryStatus(rows[0])).toMatchObject({
    syncStatus: 'OutOfSync',
    healthStatus: 'Degraded',
    syncRevision: 'spoke',
    operationStatePhase: 'Failed',
  });
  app.metadata.uid = '98765';
  expect(standalonePull([app], [work])).toEqual([{ app, cluster: 'east' }]);
  app.metadata.uid = '12345-678';
  app.metadata.annotations[key + 'ocm-managed-cluster'] = 'west';
  expect(standalonePull([app], [work])).toEqual([{ app, cluster: 'west' }]);
  app.metadata.annotations[key + 'ocm-managed-cluster'] = 'east';
  app.metadata.annotations[key + 'ocm-managed-cluster-app-namespace'] = 'prod';
  expect(deliveryStatus(rows[0]).syncRevision).toBeUndefined();
  manifest.resourceMeta.namespace = 'prod';
  expect(deliveryStatus(rows[0]).syncRevision).toBe('spoke');
  expect(
    gitOpsProblems(
      [app],
      [work],
      [],
      [],
      [],
      pullTargetCheck({ items: null, error: null }, { items: [work], error: null })
    )
  ).toMatchObject([{ target: 'east', state: 'GitOps operation failed' }]);
  feedback.observedGeneration = 1;
  expect(
    gitOpsProblems(
      [app],
      [work],
      [],
      [],
      [],
      pullTargetCheck({ items: null, error: null }, { items: [work], error: null })
    )
  ).toEqual([]);
  expect(deliveryStatus(rows[0]).healthStatus).toBeUndefined();
  expect(deliveryStatus(standalonePull([app], [])[0]).syncRevision).toBeUndefined();
  app.metadata.labels = {};
  expect(standalonePull([app], [work])).toEqual([]);
  expect(deliveryStatus({ app, cluster: 'east' }).healthStatus).toBe('Healthy');
});

it('resolves policy set and template dependencies independently for each spoke', () => {
  const rule = {
    apiVersion: policyGroup + '/v1',
    kind: 'Policy',
    name: 'team.guard',
    compliance: 'Compliant',
  };
  const clusters = [{ clustername: 'east' }, { clustername: 'west' }];
  const policy = {
    cluster: 'hub',
    metadata: { namespace: 'team' },
    jsonData: {
      spec: {
        dependencies: [
          {
            ...rule,
            kind: 'PolicySet',
            apiVersion: policyGroup + '/v1beta1',
            name: 'prerequisites',
          },
        ],
        'policy-templates': [
          { objectDefinition: { metadata: { name: 'install' } } },
          {
            objectDefinition: { metadata: { name: 'cleanup' } },
            extraDependencies: [{ ...rule, name: 'prune' }],
            ignorePending: true,
          },
        ],
      },
      status: { status: clusters },
    },
  } as unknown as Policy;
  const set = {
    cluster: 'hub',
    metadata: { name: 'prerequisites', namespace: 'team' },
    jsonData: { spec: { policies: ['guard'] } },
  } as unknown as PolicySet;
  const guard = {
    cluster: 'hub',
    metadata: { name: 'guard', namespace: 'team' },
    jsonData: {
      status: {
        status: [
          { clustername: 'east', compliant: 'NonCompliant' },
          { clustername: 'west', compliant: 'Compliant' },
        ],
      },
    },
  } as unknown as Policy;
  const rows = dependencyRows(policy, [guard], [set]);
  policy.jsonData.status.status[0].compliant = 'Pending';
  expect(policyProblems([policy, guard], [set], [], [])).toMatchObject([
    {
      target: 'east',
      state: 'Waiting for dependencies',
      reason: expect.stringContaining('install'),
    },
  ]);
  policy.jsonData.spec.disabled = true;
  expect(policyProblems([policy, guard], [set], [], [])).toEqual([]);
  expect(rows.filter(r => r.cluster === 'east').map(r => r.state)).toEqual([
    'Blocked',
    'Waiting (ignorePending)',
    'Unknown',
  ]);
  expect(rows.filter(r => r.cluster === 'west').map(r => r.state)).toEqual([
    'Satisfied',
    'Satisfied',
    'Unknown',
  ]);
  expect(
    dependencyRows(policy, [{ ...guard, cluster: 'other' } as Policy], [set]).every(
      r => r.state === 'Unknown'
    )
  ).toBe(true);
});

it.each(['ConfigurationPolicy', 'CertificatePolicy'])(
  'matches %s dependencies to an unambiguous template report on the same spoke',
  kind => {
    const dependency = {
      kind,
      apiVersion: policyGroup + '/v1',
      name: 'namespaces',
      compliance: 'Compliant',
    };
    const labels = { [policyGroup + '/root-policy']: 'fleet.install' };
    const policy = {
      cluster: 'hub',
      metadata: { namespace: 'east', labels },
      jsonData: { spec: { dependencies: [dependency] } },
    } as unknown as Policy;
    const other = {
      cluster: 'hub',
      metadata: {
        namespace: 'east',
        labels: { [policyGroup + '/root-policy']: 'fleet.bootstrap' },
      },
      jsonData: {
        spec: {
          'policy-templates': [
            { objectDefinition: { ...dependency, metadata: { name: 'namespaces' } } },
          ],
        },
        status: { details: [{ templateMeta: { name: 'namespaces' }, compliant: 'NonCompliant' }] },
      },
    } as unknown as Policy;
    expect(dependencyRows(policy, [other], [])[0]).toMatchObject({
      item: other,
      observed: 'NonCompliant',
      state: 'Blocked',
    });
    const duplicate = {
      ...other,
      metadata: { ...other.metadata, labels: { [policyGroup + '/root-policy']: 'fleet.previous' } },
    } as Policy;
    expect(dependencyRows(policy, [other, duplicate], [])[0].state).toBe('Unknown');
  }
);

it('attributes automation jobs only to the current automation UID', () => {
  const automation = {
    cluster: 'hub',
    metadata: { name: 'fix', namespace: 'team', uid: 'new' },
  } as PolicyAutomation;
  function job(uid: string) {
    return {
      cluster: 'hub',
      metadata: {
        namespace: 'team',
        labels: { [policyGroup + '/policyautomation-name']: 'fix' },
        ownerReferences: [{ kind: 'PolicyAutomation', controller: true, uid }],
      },
      jsonData: {
        spec: { extra_vars: { target_clusters: ['east'] } },
        status: { ansibleJobResult: { status: 'successful' } },
      },
    } as unknown as AnsibleJob;
  }
  const failure = job('new');
  failure.jsonData.status.ansibleJobResult.status = 'error';
  const old = job('old');
  old.jsonData.status.ansibleJobResult.failed = true;
  expect(policyProblems([], [], [automation], [old, failure, job('new')])).toMatchObject([
    { item: failure, target: 'east', state: 'Ansible job failed' },
  ]);
  failure.jsonData.spec.extra_vars.target_clusters.push('west');
  failure.metadata.creationTimestamp = '2026-01-01T00:00:00Z';
  const retry = job('new');
  retry.metadata.creationTimestamp = '2026-01-02T00:00:00Z';
  expect(policyProblems([], [], [automation], [retry, failure])).toMatchObject([
    { item: failure, target: 'west', state: 'Ansible job failed' },
    { item: failure, target: 'east', state: 'Earlier Ansible job failed' },
  ]);
  expect(automationJobs(automation, [job('old'), job('new')])).toMatchObject([
    { targets: ['east'], result: 'successful' },
  ]);
});

it('reports FleetConfig mismatches without claiming a hidden Hub is missing', () => {
  const spoke = {
    kind: 'Spoke',
    metadata: {},
    jsonData: {
      spec: {
        hubRef: { name: 'example', namespace: 'infra' },
        addOns: [{ configName: 'requested' }],
      },
      status: { enabledAddons: ['old'] },
    },
  } as unknown as FleetSpoke;
  expect(missingHub(spoke, [], ['team'])).toBeUndefined();
  expect(missingHub(spoke, [], ['infra'])).toBe('infra/example');
  expect(fleetDifferences(spoke).map(r => r.reason)).toEqual(['requested', 'old']);
  const hub = {
    kind: 'Hub',
    metadata: {},
    jsonData: {
      spec: { hubAddOns: [{ name: 'argocd', installNamespace: 'apps' }] },
      status: { installedHubAddOns: [{ name: 'argocd', namespace: 'apps', bundleVersion: 'old' }] },
    },
  } as unknown as FleetHub;
  expect(fleetDifferences(hub)[0].reason).toBe('apps/argocd/old → apps/argocd/latest');
  hub.jsonData.status.installedHubAddOns[0].bundleVersion = 'latest';
  expect(fleetDifferences(hub)).toEqual([]);
});

it('does not carry successful proxy signing over to a new configuration', () => {
  const config = {
    metadata,
    jsonData: {
      status: {
        lastObservedGeneration: 1,
        conditions: [{ type: 'AgentServerSecretSigned', status: 'True' }],
      },
    },
  } as unknown as ManagedProxyConfiguration;
  expect(proxyConditions(config).every(c => c.state === 'Unknown')).toBe(true);
  config.jsonData.status.lastObservedGeneration = 2;
  expect(proxyConditions(config).find(c => c.type === 'AgentServerSecretSigned')?.state).toBe(
    'True'
  );
});

it('rejects swapped decision groups even with unchanged totals and index zero', () => {
  const groupName = clusterGroup + '/decision-group-name';
  const groupIndex = clusterGroup + '/decision-group-index';
  const decisions = ['canary', ''].map((name, i) => ({
    cluster: 'hub',
    metadata: {
      name: 'app-' + i,
      namespace: 'team',
      labels: { [placementLabel]: 'app', [groupIndex]: String(i), [groupName]: name },
    },
    decisions: [{ clusterName: i ? 'west' : 'east' }],
  })) as unknown as PlacementDecision[];
  const parent = {
    cluster: 'hub',
    metadata: { name: 'app', namespace: 'team' },
    jsonData: {
      status: {
        decisionGroups: [
          {
            decisionGroupIndex: 0,
            decisionGroupName: 'canary',
            clusterCount: 1,
            decisions: ['app-0'],
          },
          { decisionGroupIndex: 1, decisionGroupName: '', clusterCount: 1, decisions: ['app-1'] },
        ],
      },
    },
  } as unknown as Placement;
  expect(decisionCoverage([parent], decisions.slice(0, 1))).toEqual({
    items: [],
    pending: [parent],
  });
  expect(decisionCoverage([parent], decisions)).toEqual({ items: decisions, pending: [] });
  delete decisions[0].metadata.labels[groupName];
  expect(decisionCoverage([parent], decisions)).toEqual({ items: [], pending: [parent] });
  decisions[0].metadata.labels[groupName] = 'canary';
  decisions[0].metadata.labels[groupIndex] = '1';
  expect(completeReports([parent], decisions)).toEqual([]);
  decisions[0].metadata.labels[groupIndex] = '0';
  decisions[1].metadata.labels[groupName] = 'canary';
  expect(completeReports([parent], decisions)).toEqual([]);
});

it('reports current feedback errors independently of availability and hides obsolete failures', () => {
  const failed = {
    type: 'StatusFeedbackSynced',
    status: 'False',
    reason: 'StatusFeedbackSyncFailed',
    observedGeneration: 0,
  };
  const row = {
    resourceMeta: { kind: 'Deployment', namespace: 'app', name: 'api' },
    conditions: [...conditions, failed],
  };
  const data = { metadata, status: { conditions, resourceStatus: { manifests: [row] } } };
  expect(workState(data)).toBe('Available');
  expect(manifestSeverity(row.conditions)).toBe('warning');
  expect(workFeedbackFailures(data)).toEqual(['Deployment/app/api · StatusFeedbackSyncFailed']);
  const parent = {
    cluster: 'hub',
    object: data,
    type: {
      group: workGroup,
      kind: 'ManifestWork',
      resource: 'manifestworks',
      apiVersion: 'v1',
      namespaced: true,
    },
  };
  expect(statusOf(parent)).toBe('warning');
  failed.observedGeneration = 1;
  expect(statusOf(parent)).toBe('success');
  expect(workFeedbackFailures(data)).toEqual([]);
  failed.observedGeneration = 2;
  data.metadata = { ...metadata, generation: 3 };
  expect(workFeedbackFailures(data)).toEqual([]);
});

it('requires a live set on the binding hub even when Bound still reports success', () => {
  const set = { cluster: 'hub', metadata: { name: 'shared' } } as ManagedClusterSet;
  const binding = {
    cluster: 'hub',
    metadata: { name: 'shared', namespace: 'team' },
    jsonData: { status: { conditions: [{ type: 'Bound', status: 'True' }] } },
  } as ManagedClusterSetBinding;
  const placement = {
    cluster: 'hub',
    metadata: { namespace: 'team' },
    jsonData: { spec: { clusterSets: ['shared'] } },
  } as Placement;
  expect(placementProblems(placement, boundSets([set], [binding])(placement))).toEqual([]);
  set.cluster = 'other';
  expect(placementProblems(placement, boundSets([set], [binding])(placement))).toMatchObject([
    { state: 'No matching cluster set binding' },
  ]);
});

it('uses the binding failure transition time only when the scheduler reports that failure', () => {
  const failure = {
    type: 'PlacementSatisfied',
    status: 'False',
    reason: 'NoIntersection',
    message: 'No bound sets match',
    lastTransitionTime: '2026-01-02T00:00:00Z',
  };
  const placement = {
    metadata: { namespace: 'team' },
    jsonData: { spec: { clusterSets: ['shared'] }, status: { conditions: [failure] } },
  } as Placement;
  expect(placementProblems(placement)).toMatchObject([
    {
      state: 'No matching cluster set binding',
      since: failure.lastTransitionTime,
      reason: failure.message,
    },
  ]);
  failure.reason = 'AllManagedClusterSetsEmpty';
  const [missing] = placementProblems(placement, new Set());
  expect(missing.since).toBeUndefined();
  expect(missing.reason).toBe('shared');
});

it('distinguishes revoked acceptance from a new member and respects clock-check opt-out', () => {
  const item = {
    metadata: { name: 'east' },
    jsonData: { spec: { hubAcceptsClient: false }, status: { conditions: [] } },
  } as unknown as ManagedCluster;
  expect(deniedByHub(item)).toBeFalsy();
  item.jsonData.status.conditions.push(
    { type: 'HubAcceptedManagedCluster', status: 'False', reason: 'HubClusterAdminDenied' },
    {
      type: 'ManagedClusterConditionClockSynced',
      status: 'False',
      reason: 'ManagedClusterClockOutOfSync',
    }
  );
  expect(deniedByHub(item).reason).toBe('HubClusterAdminDenied');
  expect(clockDrift(item).reason).toBe('ManagedClusterClockOutOfSync');
  item.jsonData.spec.hubAcceptsClient = true;
  item.metadata.annotations = {
    'registration.open-cluster-management.io/skip-clock-sync-check': 'true',
  };
  expect(deniedByHub(item)).toBeFalsy();
  expect(clockDrift(item)).toBeUndefined();
});

it('matches the exact executor or its service account group and only current apply denials', () => {
  const account = { name: 'runner', namespace: 'ops' };
  const subject = { kind: 'ServiceAccount', ...account };
  const spec = {
    clusterRoleBinding: {
      name: 'ops',
      subject: { kind: 'Group', name: 'system:serviceaccounts:ops' },
    },
    roleBindings: [
      { name: 'valid', subjects: [subject] },
      { name: 'local', namespace: 'ops', subject: { kind: 'ServiceAccount', name: 'runner' } },
      { name: 'remote', namespace: 'other', subject: { kind: 'ServiceAccount', name: 'runner' } },
      { name: 'wrong', subject, subjects: [{ ...subject, namespace: 'other' }] },
      { name: 'prefix', subject: { ...subject, name: 'runner-prod' } },
    ],
  };
  expect(executorBindings(permissionRows(spec, 'grant'), account).map(b => b.name)).toEqual([
    'ops',
    'valid',
    'local',
  ]);
  const failure = {
    type: 'Applied',
    status: 'False',
    message: 'not allowed to apply the resource',
    observedGeneration: 2,
  };
  const work = {
    metadata,
    jsonData: {
      metadata,
      status: {
        conditions: [{ ...failure, observedGeneration: 1 }],
        resourceStatus: {
          manifests: [{ resourceMeta: { kind: 'Pod', name: 'app' }, conditions: [failure] }],
        },
      },
    },
  } as unknown as ManifestWork;
  expect(executorFailures(work)).toEqual(['Pod/app · not allowed to apply the resource']);
});

it('avoids the managed lease until Hosted mode resolves and isolates add-ons on a shared host', () => {
  const item = {
    cluster: 'hub',
    metadata: {
      name: 'metrics',
      namespace: 'east',
      annotations: { [addonGroup + '/install-mode']: 'Hosted' },
    },
    jsonData: {},
  } as unknown as ManagedClusterAddOn;
  expect(leaseTarget(item)).toBeUndefined();
  item.metadata.annotations[addonGroup + '/hosting-cluster-name'] = 'host';
  expect(leaseTarget(item).cluster).toBe('host');
  const definition = {
    metadata: { annotations: { [addonGroup + '/hosted-mode-auto-discovery']: 'Enable' } },
    jsonData: { spec: { hostedModeAutoDiscovery: { mode: 'Disable' } } },
  } as unknown as ClusterManagementAddOn;
  expect(discoveryMode(definition)).toBe('Disable');
  const works = ['east', 'west'].map(ns => ({
    cluster: 'hub',
    metadata: {
      namespace: 'host',
      labels: {
        'open-cluster-management.io/addon-name': 'metrics',
        'open-cluster-management.io/addon-namespace': ns,
      },
    },
  })) as unknown as ManifestWork[];
  expect(hostingWorks(item, 'host', works)).toEqual([works[0]]);
});

it('separates configured auto-approval identities from gate state and strips URL credentials', () => {
  const settings = hubSettings({
    registrationConfiguration: {
      registrationDrivers: [{ authType: 'grpc', grpc: { autoApprovedIdentities: ['user-a'] } }],
    },
  });
  expect(settings.approval).toBe(false);
  expect(settings.drivers[0].identities).toEqual(['user-a']);
  expect(
    serverOrigins([{ url: 'https://user:pass@api.test:8443/a?token=t' }, { url: 'invalid' }])
  ).toEqual(['https://api.test:8443']);
});

it('compares singleton images only through the current Deployment and ReplicaSet owners', () => {
  const agent = {
    metadata: { name: 'east' },
    cluster: 'host',
    agentNamespace: 'east',
    deployMode: 'SingletonHosted',
    jsonData: {
      spec: {
        imagePullSpec: 'agent:v2',
        agentConfiguration: {
          bindConfiguration: { metricsPort: 0 },
          workAgentConfiguration: { bindConfiguration: { metricsPort: 8081 } },
        },
      },
    },
  } as unknown as Klusterlet;
  expect(agentComponents(agent)).toMatchObject([{ bind: { metricsPort: 0 } }]);
  const base = (
    kind: string,
    name: string,
    parent?: { kind: string; metadata: { uid: string } }
  ) => ({
    cluster: 'host',
    kind,
    metadata: {
      name,
      namespace: 'east',
      uid: name,
      ownerReferences: parent
        ? [{ uid: parent.metadata.uid, kind: parent.kind, controller: true, apiVersion: 'apps/v1' }]
        : [],
    },
    jsonData: {
      apiVersion: 'apps/v1',
      spec: { containers: [{ name: 'klusterlet-agent', image: 'agent:v1' }] },
    },
  });
  const deploy = base('Deployment', 'east-agent');
  const rs = base('ReplicaSet', 'rs', deploy);
  const pod = base('Pod', 'active', rs);
  const old = base('Pod', 'stale', base('ReplicaSet', 'old'));
  const objects = (items: ReturnType<typeof base>[]) =>
    items as unknown as Parameters<typeof agentContainers>[1];
  expect(
    agentContainers(agent, objects([deploy]), objects([rs]), objects([pod, old]))
  ).toMatchObject([{ pod, mismatch: true }]);
});

it('orders recorded times across the matching placement and workload, omitting stale transitions', () => {
  const work = {
    kind: 'ManifestWork',
    cluster: 'hub',
    metadata: {
      ...metadata,
      namespace: 'east',
      labels: { [workGroup + '/placementname']: 'app' },
      annotations: { [workGroup + '/manifestworkreplicaset-owner']: 'team/roll' },
      creationTimestamp: '2026-04-01T09:00:00Z',
    },
    jsonData: {
      metadata,
      status: {
        conditions: [
          { ...conditions[0], observedGeneration: 1, lastTransitionTime: '2026-04-01T09:01:00Z' },
        ],
      },
    },
  } as unknown as ManifestWork;
  const decisions = ['other', 'hub'].map(cluster => ({
    cluster,
    kind: 'PlacementDecision',
    metadata: {
      namespace: 'team',
      labels: { [placementLabel]: 'app' },
      creationTimestamp: '2026-04-01T08:00:00Z',
    },
    decisions: [{ clusterName: 'east' }],
    jsonData: {},
  })) as unknown as PlacementDecision[];
  expect(selectedShard(work, decisions)).toBe(decisions[1]);
  const pod = {
    kind: 'Pod',
    metadata: { name: 'app' },
    jsonData: {
      status: {
        containerStatuses: [
          { name: 'server', state: { running: { startedAt: '2026-04-01T09:02:00Z' } } },
        ],
      },
    },
  };
  const events = milestones([pod, work, decisions[1]] as unknown as Parameters<
    typeof milestones
  >[0]);
  expect(events.map(e => e.resource.split('/')[0])).toEqual([
    'PlacementDecision',
    'ManifestWork',
    'Pod',
  ]);
});

it('withholds the entire rollout queue when a canary shard loses its group index', () => {
  const owner = {
    placementRefs: [
      {
        name: 'app',
        rolloutStrategy: {
          type: 'Progressive',
          progressive: { maxConcurrency: 1, mandatoryDecisionGroups: [{ groupIndex: 0 }] },
        },
      },
    ],
    jsonData: { spec: {} },
  } as unknown as ManifestWorkReplicaSet;
  const index = clusterGroup + '/decision-group-index';
  const decisions = ['z-canary', 'a-stable'].map((clusterName, i) => ({
    metadata: { labels: { [placementLabel]: 'app', [index]: String(i) } },
    decisions: [{ clusterName }],
  })) as unknown as PlacementDecision[];
  const next = () => rolloutRows(owner, [], decisions).find(r => r.next)?.clusterName;
  expect(next()).toBe('z-canary');
  delete decisions[0].metadata.labels[index];
  expect(next()).toBeUndefined();
  decisions[0].metadata.labels[index] = 'bad';
  expect(next()).toBeUndefined();
  decisions[0].metadata.labels[index] = '0';
  expect(next()).toBe('z-canary');
});

it('keeps desired revisions visible until each Argo CD source reports its own revision', () => {
  const sources = [
    { repoURL: 'https://example.org/chart', targetRevision: '1.0' },
    { repoURL: 'https://example.org/values', targetRevision: 'main' },
  ];
  const sync = { revisions: ['rev1'] };
  const app = {
    metadata: { name: 'app' },
    jsonData: { spec: { sources }, status: { sync } },
  } as unknown as Application;
  const revision = () => deliveryStatus({ app, cluster: 'east' }).syncRevision;
  expect(revision()).toBe(
    'https://example.org/chart → 1.0 → rev1 / https://example.org/values → main → -'
  );
  sync.revisions.push('rev2');
  expect(revision()).toContain('main → rev2');
  sync.revisions = [];
  expect(revision()).toBe(
    'https://example.org/chart → 1.0 → - / https://example.org/values → main → -'
  );
});

it('waits for pull payload changes while ignoring the controller’s in-cluster destination rewrite', () => {
  const prefix = 'apps.open-cluster-management.io/';
  const source = { repoURL: 'https://example.org/repo', targetRevision: 'release' };
  const app = {
    cluster: 'hub',
    metadata: {
      name: 'app',
      namespace: 'team',
      uid: 'abcde-123',
      labels: { [prefix + 'pull-to-ocm-managed-cluster']: 'true' },
      annotations: { [prefix + 'ocm-managed-cluster']: 'east' },
    },
    jsonData: { spec: { sources: [source], destination: { name: 'east', namespace: 'prod' } } },
  } as unknown as Application;
  const payload = {
    apiVersion: 'argoproj.io/v1alpha1',
    kind: 'Application',
    metadata: { name: 'app', namespace: 'team' },
    spec: {
      sources: [{ ...source }],
      destination: { name: '', server: 'https://kubernetes.default.svc', namespace: 'prod' },
    },
  };
  const work = {
    cluster: 'hub',
    metadata: {
      name: 'app-abcde',
      namespace: 'east',
      annotations: {
        [prefix + 'hub-application-name']: 'app',
        [prefix + 'hub-application-namespace']: 'team',
      },
    },
    jsonData: {
      metadata,
      spec: { workload: { manifests: [payload] } },
      status: {
        resourceStatus: {
          manifests: [
            {
              resourceMeta: { group: 'argoproj.io', kind: 'Application', ...payload.metadata },
              conditions,
              statusFeedback: {
                values: [
                  { name: 'syncStatus', fieldValue: { string: 'Synced' } },
                  { name: 'syncRevision', fieldValue: { string: 'f00ba4' } },
                ],
              },
            },
          ],
        },
      },
    },
  } as unknown as ManifestWork;
  const status = () => deliveryStatus(standalonePull([app], [work])[0]);
  expect(status().syncStatus).toBe('Synced');
  source.targetRevision = 'v2';
  expect(status().syncStatus).toBeUndefined();
  expect(
    gitOpsProblems(
      [app],
      [work],
      [],
      [],
      [],
      pullTargetCheck({ items: null, error: null }, { items: [work], error: null })
    )
  ).toMatchObject([{ state: 'Waiting for Work update', target: 'east' }]);
  payload.spec.sources[0].targetRevision = 'v2';
  expect(status().syncRevision).toBe('f00ba4');
  payload.spec.destination.server = 'https://unrelated.example.org';
  expect(status().syncRevision).toBeUndefined();
  payload.spec.destination.server = '';
  expect(status().syncRevision).toBeUndefined();
  payload.spec.destination.server = 'https://kubernetes.default.svc';
  payload.spec.destination.namespace = 'other';
  expect(status().syncRevision).toBeUndefined();
});

it('reports an unhealthy reconcile even when every requested condition already matches', () => {
  for (const kind of ['Hub', 'Spoke']) {
    const condition = { type: 'Ready', status: 'True', wantStatus: 'True' };
    const item = {
      kind,
      metadata,
      jsonData: { spec: {}, status: { phase: 'Unhealthy', conditions: [condition] } },
    } as unknown as FleetHub | FleetSpoke;
    expect(fleetDifferences(item)).toEqual([
      { state: 'Reconciliation issue', reason: 'Unhealthy' },
    ]);
    condition.status = 'False';
    expect(fleetDifferences(item)).toHaveLength(1);
    item.jsonData.status.phase = kind === 'Hub' ? 'Initializing' : 'Joining';
    expect(fleetDifferences(item)).toEqual([]);
  }
});

it('reports failed token refresh before expiry and clears the failure after recovery', () => {
  const condition = {
    type: 'TokenReported',
    status: 'False',
    reason: 'TokenReportFailed',
    message: 'issuer unavailable',
  };
  const account = {
    metadata,
    jsonData: { status: { expirationTimestamp: '2099-01-01T00:00:00Z', conditions: [condition] } },
  } as unknown as ManagedServiceAccount;
  expect(tokenFailure(account)).toBe('TokenReportFailed · issuer unavailable');
  condition.status = 'True';
  expect(tokenFailure(account)).toBeUndefined();
});

it('keeps overlapping targets out of concurrency while their Work is retained by a missing Placement', () => {
  const owner = {
    cluster: 'hub',
    metadata: { namespace: 'ops' },
    jsonData: { spec: {} },
    placementRefs: [
      { name: 'lost' },
      { name: 'app', rolloutStrategy: { type: 'Progressive', progressive: { maxConcurrency: 1 } } },
    ],
  } as unknown as ManifestWorkReplicaSet;
  const source = (name: string, cluster = 'hub', namespace = 'ops') =>
    ({ cluster, metadata: { namespace, name } } as Placement);
  const missing = missingPlacements(owner, [
    source('app'),
    source('lost', 'other'),
    source('lost', 'hub', 'other'),
  ]);
  const retained = {
    metadata: {
      name: 'old',
      namespace: 'east',
      labels: { 'work.open-cluster-management.io/placementname': 'lost' },
    },
    jsonData: { spec: {} },
  } as unknown as ManifestWork;
  const decisions = [
    {
      metadata: {
        labels: { [placementLabel]: 'app', [clusterGroup + '/decision-group-index']: '0' },
      },
      decisions: [{ clusterName: 'east' }, { clusterName: 'west' }],
    },
  ] as PlacementDecision[];
  const queue = (absent: Set<string>) =>
    rolloutRows(owner, [retained], decisions, Date.now(), [], absent);
  const rows = queue(missing);
  expect(rows.find(r => r.clusterName === 'east')?.retainedWorks).toEqual([retained]);
  const extra = {
    ...retained,
    metadata: { ...retained.metadata, name: 'another' },
  } as ManifestWork;
  for (const works of [
    [extra, retained],
    [retained, extra],
  ]) {
    const east = rolloutRows(owner, works, decisions, Date.now(), [], missing).find(
      r => r.clusterName === 'east'
    );
    expect(east.retainedWorks).toEqual([extra, retained]);
    expect(east.reason).toBe('lost');
  }
  expect(rows.find(r => r.next)?.clusterName).toBe('west');
  expect(
    queue(missingPlacements(owner, [source('app'), source('lost')])).find(r => r.next)?.clusterName
  ).toBe('east');
});

it('uses the issued token lifetime for automatic refresh even with legacy rotation disabled', () => {
  const start = Date.parse('2026-01-01T00:00:00Z');
  const account = {
    jsonData: {
      spec: { rotation: { validity: '8760h', enabled: false } },
      status: {
        expirationTimestamp: '2026-01-01T10:00:00Z',
        tokenSecretRef: { lastRefreshTimestamp: new Date(start).toISOString() },
      },
    },
  } as unknown as ManagedServiceAccount;
  const check = (ms: number) => tokenTiming(account, start + ms);
  expect(check(0).refresh).toBe('2026-01-01T08:00:00.000Z');
  expect(check(28804999).state).toBeUndefined();
  expect(check(28805000).state).toBe('Token refresh overdue');
  expect(check(36000000).state).toBe('Expired');
});

it('prioritizes enabled properties before sorting and limiting non-reserved spoke claims', () => {
  const cluster = { clusterClaims: [{ name: 'a', value: 'new' }] } as unknown as ManagedCluster;
  const claims = ['a', 'b', 'c', 'id.k8s.io', 'z.company'].map(name => ({
    kind: 'ClusterClaim',
    metadata: { name },
    claimValue: 'old',
  })) as ClusterClaim[];
  const properties = ['a', 'b', 'x'].map(name => ({
    kind: 'ClusterProperty',
    metadata: {
      name,
      labels: name === 'b' ? { 'open-cluster-management.io/spoke-only': 'false' } : {},
    },
    claimValue: 'new',
  })) as ClusterProperty[];
  const compare = (mode: string) =>
    claimComparison(cluster, claims, properties, {
      jsonData: {
        spec: {
          registrationConfiguration: {
            featureGates: [{ feature: 'ClusterProperty', mode }],
            clusterClaimConfiguration: {
              maxCustomClusterClaims: 2,
              reservedClusterClaimSuffixes: ['.company'],
            },
          },
        },
      },
    } as unknown as Klusterlet);
  const enabled = compare('Enable');
  expect(enabled.map(r => r.expected)).toEqual(['new', 'old', undefined, 'old', undefined, 'old']);
  expect(enabled[0]).toMatchObject({ state: 'In sync', source: 'ClusterProperty' });
  expect(enabled[1].source).toBe('ClusterClaim');
  expect(enabled[2].state).toBe('Custom claim limit exceeded');
  const disabled = compare('Disable');
  expect(disabled[0]).toMatchObject({ state: 'Different', source: 'ClusterClaim' });
  expect(disabled[4].state).toBe('Feature disabled');
  const selector = {
    claimSelector: { matchExpressions: [{ key: 'a', operator: 'In', values: ['new'] }] },
  };
  const placement = {
    metadata: {},
    jsonData: {
      spec: {
        predicates: [{ requiredClusterSelector: selector }],
        decisionStrategy: {
          groupStrategy: {
            decisionGroups: [{ groupName: 'canary', groupClusterSelector: selector }],
          },
        },
      },
    },
  } as unknown as Placement;
  expect(claimSelectorChanges([placement], enabled)).toEqual([]);
  expect(
    claimSelectorChanges([placement], disabled).map(({ name, before, after }) => [
      name,
      before,
      after,
    ])
  ).toEqual([
    ['predicates[0]', true, false],
    ['decisionGroups · canary', true, false],
  ]);
  expect(claimComparison(cluster, claims, properties)[0].state).toBe('Agent configuration unknown');
});

it('relates managed account grants to the executor only in the reported agent namespace on that hub', () => {
  const addons = ['other', 'hub'].map(cluster => ({
    cluster,
    metadata: { namespace: 'east', name: 'managed-serviceaccount' },
    jsonData: { status: { namespace: cluster + '-agent' }, spec: { installNamespace: 'old' } },
  })) as unknown as ManagedClusterAddOn[];
  const spec = {
    roleBindings: [
      {
        name: 'read',
        subject: {
          kind: 'ManagedServiceAccount',
          name: 'bob',
          apiGroup: 'authentication.open-cluster-management.io',
        },
      },
    ],
  };
  const converted = {
    ...addons[1],
    metadata: {
      ...addons[1].metadata,
      annotations: {
        'addon.open-cluster-management.io/v1alpha1-install-namespace': 'custom-agent',
      },
    },
    jsonData: { spec: {} },
  } as unknown as ManagedClusterAddOn;
  expect(managedAccountNamespace([converted], 'hub', 'east')).toBe('custom-agent');
  const account = { name: 'bob', namespace: 'hub-agent' };
  expect(
    executorBindings(
      permissionRows(spec, 'grant'),
      account,
      managedAccountNamespace(addons, 'hub', 'east')
    )
  ).toHaveLength(1);
  expect(
    executorBindings(
      permissionRows(spec, 'grant'),
      account,
      managedAccountNamespace(addons, 'other', 'east')
    )
  ).toHaveLength(0);
  expect(
    executorBindings(
      permissionRows(spec, 'grant'),
      account,
      managedAccountNamespace(addons, 'hub', 'west')
    )
  ).toHaveLength(0);
  const status = {
    conditions: [{ type: 'AppliedRBACManifestWork', status: 'False' }],
    resourceStatus: {
      roleBindings: [
        {
          name: 'read',
          namespace: 'ops',
          condition: [{ type: 'Applied', status: 'False', reason: 'Forbidden' }],
        },
      ],
      clusterRoles: [{ name: 'ok', condition: [{ type: 'Applied', status: 'True' }] }],
    },
  };
  expect(permissionStatus({ status }).problems).toEqual(['RoleBinding/ops/read · Forbidden']);
});

it('distinguishes skipped local pulls from unregistered targets and absent Works on the same hub', () => {
  const key = 'apps.open-cluster-management.io/';
  const annotations = { [key + 'ocm-managed-cluster']: 'east' };
  const app = {
    cluster: 'hub',
    metadata: {
      namespace: 'apps',
      name: 'web',
      uid: '12345-678',
      labels: { [key + 'pull-to-ocm-managed-cluster']: 'True' },
      annotations,
    },
    jsonData: {},
  } as unknown as Application;
  const member = {
    cluster: 'hub',
    metadata: { name: 'east', labels: { 'local-cluster': 'TRUE' } },
  } as unknown as ManagedCluster;
  const issues = (error?: { message: string; status: number }) =>
    gitOpsProblems(
      [app],
      [],
      [],
      [],
      [],
      pullTargetCheck({ items: [member], error: null }, { items: [], error })
    );
  expect(issues()).toEqual([]);
  member.metadata.labels['local-cluster'] = 'false';
  expect(issues()).toMatchObject([
    { target: 'east', state: 'No matching ManifestWork', reason: 'east/web-12345' },
  ]);
  expect(issues({ status: 403, message: 'Forbidden' })).toEqual([]);
  annotations[key + 'ocm-managed-cluster'] = 'west';
  expect(issues()).toMatchObject([{ state: 'Pull target not registered' }]);
  delete annotations[key + 'ocm-managed-cluster'];
  expect(issues()).toMatchObject([{ state: 'Missing pull target' }]);
});

it('uses generated RBAC names and ignores superseded validation errors while awaiting a new Work', () => {
  const spec = {
    clusterRoleBinding: { subject: { kind: 'User', name: 'a' } },
    roleBindings: [
      { name: 'alias', namespaceSelector: {}, roleRef: { kind: 'Role', name: 'old' } },
    ],
  };
  expect(permissionRows(spec, 'grant')).toMatchObject([
    { name: 'grant', reference: 'ClusterRole/grant' },
    { name: 'grant', reference: 'Role/grant' },
  ]);
  const status = {
    conditions: [
      {
        type: 'AppliedRBACManifestWork',
        status: 'False',
        reason: 'ApplyRBACManifestWorkNotComplete',
      },
      { type: 'ValidateRolesExist', status: 'False', reason: 'NotFound' },
    ],
    resourceStatus: { roles: [{ name: 'old', condition: [{ type: 'Applied', status: 'False' }] }] },
  };
  const object = { metadata, spec: { validate: false }, status };
  const resource = {
    object,
    type: { group: 'rbac.open-cluster-management.io', kind: 'ClusterPermission' },
  } as unknown as MapResource;
  expect(permissionStatus(object)).toMatchObject({ pending: true, problems: [] });
  expect(statusOf(resource)).toBe('warning');
  object.spec.validate = true;
  expect(permissionStatus(object).problems).toEqual([]);
  status.conditions[0].status = 'True';
  status.resourceStatus.roles = [];
  expect(permissionStatus(object).problems).toEqual(['ValidateRolesExist · NotFound']);
  expect(statusOf(resource)).toBe('error');
  object.spec.validate = false;
  expect(statusOf(resource)).toBe('success');
});

it('clears superseded binding validation and gives a current Work build failure priority over old role errors', () => {
  const validation = {
    type: 'Validation',
    reason: 'FailedValidationNoBindingsDefined',
    status: 'False',
    lastTransitionTime: '2026-01-01T10:00:00Z',
  };
  const applied = {
    type: 'AppliedRBACManifestWork',
    status: 'True',
    lastTransitionTime: '2026-01-01T10:01:00Z',
  };
  const status = {
    conditions: [validation, applied],
    resourceStatus: { roles: [{ name: 'old', condition: [{ type: 'Applied', status: 'False' }] }] },
  };
  const spec = { clusterRoleBindings: [{ name: 'access' }] };
  expect(permissionStatus({ spec: { roles: [] }, status }).problems).toEqual([
    'Validation · FailedValidationNoBindingsDefined',
  ]);
  expect(permissionStatus({ spec, status: { conditions: status.conditions } })).toMatchObject({
    applied: true,
    problems: [],
    conditions: [applied],
  });
  const namespaceError = { ...validation, reason: 'FailedValidationNotInManagedClusterNamespace' };
  expect(
    permissionStatus({ spec, status: { conditions: [namespaceError, applied] } }).problems
  ).toEqual([]);
  expect(permissionStatus({ spec, status: { conditions: [namespaceError] } }).problems).toEqual([
    'Validation · FailedValidationNotInManagedClusterNamespace',
  ]);
  Object.assign(applied, { status: 'False', reason: 'FailedBuildManifestWork' });
  expect(permissionStatus({ spec, status })).toMatchObject({
    resources: undefined,
    problems: ['AppliedRBACManifestWork · FailedBuildManifestWork'],
  });
  applied.lastTransitionTime = '2026-01-01T09:59:00Z';
  expect(permissionStatus({ spec, status })).toMatchObject({ pending: true, problems: [] });
});

it('traces only the RBAC Work controlled by the live permission on the same hub and member', () => {
  const owner = {
    kind: 'ClusterPermission',
    apiVersion: 'rbac.open-cluster-management.io/v1alpha1',
    controller: true,
    name: 'access',
    uid: 'id',
  };
  const permission = {
    cluster: 'hub',
    metadata: { ...owner, namespace: 'east' },
  } as unknown as ClusterPermission;
  const work = (cluster: string, namespace: string, ref: Partial<typeof owner> = {}) =>
    ({
      cluster,
      metadata: { namespace, ownerReferences: [{ ...owner, ...ref }] },
    } as unknown as ManifestWork);
  const match = work('hub', 'east');
  expect(
    ownedPermissionWorks(permission, [
      match,
      work('other', 'east'),
      work('hub', 'other'),
      work('hub', 'east', { uid: 'old' }),
      work('hub', 'east', { controller: false }),
      work('hub', 'east', { apiVersion: 'other/v1' }),
    ])
  ).toEqual([match]);
});

it('distinguishes a rate limited score from eligibility now and an invalid or skewed clock', () => {
  const last = '2026-01-01T10:00:00Z';
  const now = Date.parse(last) + 5000;
  expect(scoreUpdateWindow('1m', last, now)).toEqual({
    remaining: 55000,
    eligibleAt: '2026-01-01T10:01:00.000Z',
  });
  expect(scoreUpdateWindow('5s', last, now).remaining).toBe(0);
  expect(scoreUpdateWindow('0s', last, now).remaining).toBe(0);
  expect(scoreUpdateWindow('1m', undefined, now).remaining).toBe(0);
  expect(scoreUpdateWindow('1m', last, now - 6000)).toBeUndefined();
  expect(scoreUpdateWindow('bad', last, now)).toBeUndefined();
});

it('checks both EphemeralIdentity controllers without trusting pending deliveries or other hubs', () => {
  const deployment = (role: string, args: string[]) => ({
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name: 'managed-serviceaccount-addon-' + role },
    spec: { template: { spec: { containers: [{ command: ['/msa', role], args }] } } },
  });
  const args = ['--feature-gates=EphemeralIdentity=true', '--deploy-mode=AddOnTemplate'];
  const manager = {
    cluster: 'hub',
    metadata: { name: 'managed-serviceaccount-addon-manager', generation: 2 },
    jsonData: {
      ...deployment('manager', args),
      status: { observedGeneration: 2, updatedReplicas: 1, availableReplicas: 1, replicas: 1 },
    },
  };
  const metadata = {
    namespace: 'infra',
    generation: 2,
    labels: {
      'open-cluster-management.io/addon-name': 'managed-serviceaccount',
      'open-cluster-management.io/addon-namespace': 'east',
    },
  };
  const agentArgs = [
    '--cluster-name=east',
    '--feature-gates',
    'ClusterProfile=false,EphemeralIdentity=true',
  ];
  const work = {
    cluster: 'hub',
    metadata,
    jsonData: {
      metadata,
      status: { conditions },
      spec: { workload: { manifests: [deployment('agent', agentArgs)] } },
    },
  };
  const managers = {
    items: [manager] as unknown as Parameters<typeof identityControllers>[0]['items'],
    error: null,
  };
  const works = { items: [work] as unknown as ManifestWork[], error: null };
  const read = (cluster = 'hub', member = 'east') =>
    identityControllers(managers, works)(cluster, member);
  const interrupted = { ...works, watchErrors: [{ cluster: 'hub', message: 'Disconnected' }] };
  expect(identityControllers(managers, interrupted)('hub', 'east').enabled).toBeUndefined();
  const duplicate = { ...works, items: [...works.items, ...works.items] };
  expect(identityControllers(managers, duplicate)('hub', 'east').enabled).toBeUndefined();
  expect(read()).toMatchObject({ enabled: true, agentEnabled: true, managerEnabled: false });
  expect(read('other').enabled).toBeUndefined();
  expect(read('hub', 'infra').enabled).toBeUndefined();
  work.jsonData.spec.workload.manifests[0].spec.template.spec.containers[0].command = ['/agent'];
  expect(read().agentEnabled).toBe(true);
  agentArgs[2] = 'EphemeralIdentity=false';
  expect(read().enabled).toBe(false);
  manager.jsonData.status.observedGeneration = 1;
  expect(read().enabled).toBeUndefined();
  args.pop();
  manager.jsonData.status.observedGeneration = 2;
  expect(read().enabled).toBe(true);
  metadata.generation = 3;
  expect(read()).toMatchObject({ enabled: true, agentEnabled: undefined });
});

it('limits ApplicationSet generator matches to the placement and namespace that own the selected decision', () => {
  const blue = { name: 'blue', namespace: 'apps', clusters: ['west'] };
  const targets = [blue, { ...blue, namespace: 'other' }, { ...blue, name: 'green' }];
  const decisions = ['blue', 'green'].map(team => ({
    metadata: {
      name: team + '-1',
      namespace: 'apps',
      labels: { [placementLabel]: team, group: team },
    },
  })) as unknown as PlacementDecision[];
  expect(generatorTargets({ name: 'blue-1' }, 'apps', targets, decisions)).toEqual([blue]);
  expect(
    generatorTargets(
      { labelSelector: { matchLabels: { group: 'blue' } } },
      'apps',
      targets,
      decisions
    )
  ).toEqual([blue]);
  expect(generatorTargets({ name: 'blue-1' }, 'other', targets, decisions)).toEqual([]);
});

it('rejects malformed placement selectors without treating them as match-all', () => {
  const selector = (operator: string, values: string[]) =>
    placementProblem({
      predicates: [
        {
          requiredClusterSelector: {
            labelSelector: { matchExpressions: [{ operator, key: 'region', values }] },
          },
        },
      ],
    });
  expect(selector('In', [])).toBeTruthy();
  expect(selector('Exists', ['x'])).toBeTruthy();
  expect(selector('NotIn', ['x'])).toBeUndefined();
  expect(placementProblem({ clusterSets: 'global' })).toContain('clusterSets');
  expect(placementProblem({ prioritizerPolicy: { mode: 'invalid' } })).toContain('mode');
  expect(
    placementProblem({ decisionStrategy: { groupStrategy: { clustersPerDecisionGroup: '101%' } } })
  ).toBeTruthy();
});

it('uses the last matching finite toleration and drops the deadline for an unlimited rule', () => {
  const rules = [10, 30].map(tolerationSeconds => ({ key: 'a', tolerationSeconds }));
  const member = {
    metadata: { name: 'east', uid: 'uid' },
    spec: { taints: [{ key: 'a', effect: 'NoSelect', timeAdded: '2026-03-01T00:00:00Z' }] },
  };
  const at = (seconds: number, unlimited = false) =>
    selectionChecks(
      { tolerations: unlimited ? [...rules, { key: 'a' }] : rules },
      member,
      [],
      new Set(),
      true,
      Date.parse('2026-03-01T00:00:00Z') + seconds * 1000
    );
  expect(at(15).expirations).toEqual(['a · 2026-03-01T00:00:30.000Z']);
  expect(at(30).blocked).toHaveLength(1);
  expect(at(1, true).expirations).toEqual([]);
});

it('compares extended resource and PVC quantities without interpreting custom fields as capacities', () => {
  const gpu = (amount: string) => ({
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    spec: {
      template: {
        spec: {
          containers: [{ name: 'app', resources: { limits: { 'example.com/gpu': amount } } }],
        },
      },
    },
  });
  const pvc = (storage: string) => ({
    apiVersion: 'v1',
    kind: 'PersistentVolumeClaim',
    spec: { resources: { requests: { storage } } },
  });
  expect(driftPaths(gpu('1000m'), gpu('1'))).toEqual([]);
  expect(driftPaths(gpu('1'), gpu('2'))).toEqual([
    '/spec/template/spec/containers/0/resources/limits/example.com~1gpu',
  ]);
  expect(driftPaths(pvc('1024Mi'), pvc('1Gi'))).toEqual([]);
  expect(driftPaths({ ...pvc('1024Mi'), apiVersion: 'custom.io/v1' }, pvc('1Gi'))).toEqual([
    '/spec/resources/requests/storage',
  ]);
});

it('normalizes Pod quantities without changing configuration strings or custom resource ordering', () => {
  const pod = (cpu: string, memory: string) => ({
    apiVersion: 'v1',
    kind: 'Pod',
    spec: { containers: [{ name: 'app', resources: { requests: { cpu, memory } } }] },
  });
  expect(driftPaths(pod('1000m', '1Gi'), pod('1', '1024Mi'))).toEqual([]);
  expect(driftPaths({ data: { cpu: '1' } }, { data: { cpu: '1000m' } })).toEqual(['/data/cpu']);
  const first = { name: 'first' };
  const last = { name: 'last' };
  expect(
    driftPaths(
      { apiVersion: 'acme.io/v1', spec: { containers: [first, last] } },
      { spec: { containers: [last, first] } }
    )
  ).toContain('/spec/containers/0/name');
  expect(
    driftPaths({ spec: { containers: [first] } }, { spec: { containers: [first, first] } })
  ).toEqual(['/spec/containers']);
});

it('keeps repeated custom env entries in order without applying Pod name-key rules', () => {
  const desired = {
    apiVersion: 'example.io/v1',
    spec: {
      env: [
        { name: 'a', value: 1 },
        { name: 'a', value: 2 },
      ],
    },
  };
  expect(driftPaths(desired, structuredClone(desired))).toEqual([]);
  expect(driftPaths(desired, { spec: { env: [...desired.spec.env].reverse() } })).toEqual([
    '/spec/env/0/value',
    '/spec/env/1/value',
  ]);
});

it('resolves escaped labels and named container ignore rules against declared fields', () => {
  const desired = {
    metadata: { labels: { 'a.b/key': 'one', 'c.d/key': 'two' } },
    spec: { containers: [{ name: 'main', image: 'old' }] },
  };
  const live = {
    metadata: { labels: {} },
    spec: { containers: [{ name: 'injected' }, { name: 'main', image: 'new' }] },
  };
  const jsonPaths = [
    ".metadata.labels['a.b/key']",
    String.raw`.metadata.labels.c\.d/key`,
    '.spec.containers[?(@.name=="main")].image',
  ];
  const ignored = ignoredPaths(
    { type: 'ServerSideApply', serverSideApply: { ignoreFields: [{ jsonPaths }] } },
    'OnSpokePresent',
    desired
  );
  expect(ignored).toContain('/metadata/labels/a.b~1key');
  expect(driftPaths(desired, live, ignored)).toEqual([]);
});

it('expands RoleBinding selectors and checks the executor only in matching namespaces', () => {
  const rows = permissionRows(
    {
      roleBindings: [
        {
          namespaceSelector: { matchLabels: { team: 'red' } },
          subject: { kind: 'ServiceAccount', name: 'runner' },
          roleRef: { kind: 'Role', name: 'ignored' },
        },
      ],
    },
    'view'
  );
  const namespaces = ['red', 'blue'].map(team => ({ metadata: { name: team, labels: { team } } }));
  expect(expandBindings(rows, namespaces, ['blue'])).toEqual([]);
  expect(expandBindings(rows, namespaces, undefined)).toEqual([]);
  const expanded = expandBindings(rows, namespaces, []);
  expect(expanded).toMatchObject([{ name: 'view', scope: 'red', reference: 'Role/view' }]);
  expect(executorBindings(expanded, { namespace: 'red', name: 'runner' })).toHaveLength(1);
  expect(executorBindings(expanded, { namespace: 'blue', name: 'runner' })).toHaveLength(0);
  expect(
    permissionDraftProblem({
      clusterRoleBinding: {
        subject: { kind: 'ManagedServiceAccount', name: 'runner', apiGroup: 'other' },
      },
    })
  ).toContain('apiGroup');
});

it('follows transitive add-on cycles without treating shared prerequisites as cycles', () => {
  const definitions = (back: boolean) =>
    [['a', 'b', 'c'], ['b', 'c'], back ? ['c', 'a'] : ['c']].map(([name, ...deps]) => ({
      metadata: { name },
      jsonData: { spec: { dependencies: deps.map(name => ({ name })) } },
    })) as unknown as Parameters<typeof dependencyCycle>[1];
  expect(dependencyCycle('a', definitions(true))).toEqual(['a', 'b', 'c', 'a']);
  expect(dependencyCycle('a', definitions(false))).toBeUndefined();
});

it('uses explicit cleanup resource order and respects an empty override', () => {
  expect(
    cleanupResources([
      '--gc-resource-list=a/v1/one,b/v2/two',
      '--gc-resource-list',
      '/v1/configmaps',
    ])
  ).toEqual(['a/v1/one', 'b/v2/two', '/v1/configmaps']);
  expect(cleanupResources(['--gc-resource-list='])).toEqual([]);
});

it('exports identifiers and valid times without including message text or evaluating spreadsheet expressions', () => {
  const item = {
    kind: 'Policy',
    cluster: '=bad',
    metadata: { namespace: 'ns', name: 'test"quoted', uid: 'uid' },
  } as Parameters<typeof issuesCsv>[0][number]['item'];
  const csv = issuesCsv(
    [{ item, state: 'NonCompliant', reason: 'sensitive text', since: 'invalid' }],
    0
  );
  expect(csv).toContain("'=bad");
  expect(csv).toContain('test""quoted');
  expect(csv).toContain('1970-01-01T00:00:00.000Z');
  expect(csv).not.toContain('sensitive text');
  expect(csv).not.toContain('invalid');
});

it('reports missing capacity separately from explicit zero and adds mixed quantity units', () => {
  const members = [{ cpu: '500m', memory: '1Gi' }, { cpu: '1', memory: '512Mi' }, { cpu: '0' }].map(
    capacity => ({ jsonData: { status: { capacity } } })
  ) as unknown as Parameters<typeof capacityTotals>[0];
  expect(capacityTotals(members, 'capacity', 'cpu')).toEqual({ total: 1.5, missing: 0 });
  expect(capacityTotals(members, 'capacity', 'memory')).toEqual({ total: 1.5, missing: 1 });
  expect(capacityTotals(members, 'allocatable', 'memory')).toEqual({ total: 0, missing: 3 });
});

it('keeps a second active binding eligible while the first path is being deleted', () => {
  const member = { metadata: { name: 'east', uid: 'e', labels: { region: 'east' } } };
  const sets = ['deleting', 'active'].map(name => ({
    metadata: {
      name,
      uid: name,
      deletionTimestamp: name === 'deleting' ? '2026-01-01' : undefined,
    },
    spec: {
      clusterSelector: {
        selectorType: 'LabelSelector',
        labelSelector: { matchLabels: { region: 'east' } },
      },
    },
  }));
  const evaluate = (bindings: string[]) =>
    selectionChecks({}, member, sets, new Set(bindings), true, 0);
  expect(evaluate(['deleting', 'active']).eligible).toEqual(['active']);
  expect(eligibility(evaluate(['deleting']))).toBe('Excluded');
});

it('rejects a second manifest version at the same group, kind, namespace and name', () => {
  const manifests = ['apps/v1', 'apps/v1beta2'].map(apiVersion => ({
    kind: 'Deployment',
    apiVersion,
    metadata: { namespace: 'team', name: 'frontend' },
  }));
  expect(validWorkDraft({ workload: { manifests } })).toBe(false);
  manifests[1].metadata.namespace = 'other';
  expect(validWorkDraft({ workload: { manifests } })).toBe(true);
});

it('flags both duplicate and empty placement references before computing a rollout', () => {
  const ref = { name: 'red' };
  expect(validPlacementRefs([ref, ref])).toBe(false);
  expect(validPlacementRefs([ref, { name: ' ' }])).toBe(false);
  expect(
    validPlacementRefs([
      ref,
      {
        name: 'blue',
        rolloutStrategy: { type: 'Progressive', progressive: { mandatoryDecisionGroups: {} } },
      },
    ])
  ).toBe(false);
  expect(validPlacementRefs([ref, { name: 'blue' }])).toBe(true);
});

it('distinguishes an invalid ClusterRoleBinding role from an external ClusterRole', () => {
  const validate = (kind: string) =>
    permissionDraftProblem({
      clusterRoleBindings: [
        {
          roleRef: { kind, name: 'external', apiGroup: 'rbac.authorization.k8s.io' },
          subjects: [{ kind: 'Group', name: 'operators' }],
        },
      ],
    });
  expect(validate('Role')).toContain('ClusterRole');
  expect(validate('ClusterRole')).toBeUndefined();
});

it('combines replicated violations only within the same hub and keeps the other resource link', () => {
  const root = (cluster: string) => ({
    cluster,
    metadata: { name: 'rule', namespace: 'team' },
    complianceState: 'NonCompliant',
    jsonData: { status: { status: [{ clustername: 'east', compliant: 'NonCompliant' }] } },
  });
  const replica = {
    ...root('hub-a'),
    metadata: {
      name: 'team.rule',
      namespace: 'east',
      labels: { 'policy.open-cluster-management.io/root-policy': 'team.rule' },
    },
  };
  const issues = policyProblems(
    [root('hub-a'), root('hub-b'), replica] as unknown as Parameters<typeof policyProblems>[0],
    [],
    [],
    []
  );
  expect(issues).toHaveLength(2);
  expect(issues[0].related).toBe(replica);
  expect(issues[1].related).toBeUndefined();
});

it('excludes a brief pending transition and reports older waits without inventing a dependency', () => {
  const pending = (name: string, age: number) => ({
    cluster: 'hub',
    metadata: { name, namespace: 'team' },
    complianceState: 'Pending',
    jsonData: {
      status: {
        status: [
          {
            clustername: 'east',
            compliant: 'Pending',
            lastTransitionTime: new Date(Date.now() - age).toISOString(),
          },
        ],
      },
    },
  });
  const result = policyProblems(
    [pending('new', 1000), pending('old', 3600000)] as unknown as Parameters<
      typeof policyProblems
    >[0],
    [],
    [],
    []
  );
  expect(result).toMatchObject([
    {
      item: { metadata: { name: 'old' } },
      target: 'east',
      state: 'Pending without a reported blocker',
    },
  ]);
});

it('separates unversioned replica set reports from confirmation of a saved generation', () => {
  const type = 'ManifestworkApplied';
  const condition = { type, status: 'True' };
  const resource = (observedGeneration?: number) => ({
    metadata: { generation: 2 },
    status: { conditions: [{ ...condition, observedGeneration }] },
  });
  expect(replicaSetReport(resource(), type)).toMatchObject({ condition, current: false });
  expect(workCondition(resource(), type)).toBeUndefined();
  expect(replicaSetReport(resource(1), type)).toBeUndefined();
  expect(replicaSetReport(resource(2), type)).toMatchObject({ condition, current: true });
});

it('shows pending root policies even when the hub has not reported individual targets', () => {
  const policy = {
    cluster: 'hub',
    metadata: { name: 'root', namespace: 'team' },
    complianceState: 'Pending',
    jsonData: { status: { compliant: 'Pending' } },
  } as unknown as Policy;
  expect(policyProblems([policy], [], [], [])).toMatchObject([
    { item: policy, target: '', state: 'Pending without a reported blocker' },
  ]);
});

it('does not compare ordered custom fields as unordered container lists', () => {
  const desired = {
    apiVersion: 'example.org/v1',
    kind: 'Workflow',
    spec: { steps: [{ name: 'a' }, { name: 'b' }] },
  };
  const actual = { ...desired, spec: { steps: [...desired.spec.steps].reverse() } };
  expect(driftPaths(desired, actual)).toEqual(['/spec/steps/0/name', '/spec/steps/1/name']);
  expect(quantity('.5')).toBe(quantity('500m'));
  expect(quantity('1e3')).toBe(quantity('1k'));
});

it('checks the policy, trigger and job reference before reviewing automation', () => {
  const spec = {
    policyRef: 'guard',
    mode: 'everyEvent',
    automationDef: { name: 'remediate', secret: 'controller' },
  };
  expect(automationProblem(spec)).toBeUndefined();
  expect(automationProblem({ ...spec, mode: 'always' })).toContain('mode');
  expect(automationProblem({ ...spec, automationDef: { name: 'remediate' } })).toContain('secret');
  expect(automationProblem({ ...spec, delayAfterRunSeconds: -1 })).toContain(
    'delayAfterRunSeconds'
  );
});
