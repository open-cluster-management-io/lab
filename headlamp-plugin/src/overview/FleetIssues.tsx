import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SectionBox, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import { Box, Button, MenuItem, TextField } from '@mui/material';
import { useState } from 'react';
import { useHistory, useLocation } from 'react-router-dom';
import { failedInstallationStates, installationHealth } from '../addons/configuration';
import { clusterLabel } from '../clusters/clusterProfile';
import { identityControllers, useIdentityManagers } from '../clusters/EphemeralIdentity';
import { certificateExpiry, clockDrift } from '../clusters/Health';
import { permissionStatus } from '../clusters/permissionStatus';
import { deniedByHub, registrationIdentity } from '../clusters/registration';
import AddOnLink from '../common/AddOnLink';
import { namespacedObjectLink, objectLink } from '../common/CustomResourceLink';
import { elapsedTime } from '../common/duration';
import { Expandable } from '../common/Expandable';
import { accountDeadline, expiryState, tokenFailure, tokenTiming } from '../common/Expiry';
import ManagedClusterLink from '../common/ManagedClusterLink';
import { namespaceAllowed } from '../common/namespaces';
import {
  hubListError,
  hubListSettled,
  hubListState,
  isResourceListLoading,
  ResourceErrorNotice,
  ResourceListResult,
  watchWarning,
} from '../common/ResourceState';
import StatusLabel from '../common/StatusLabel';
import { useNow } from '../common/useNow';
import { getConditionStatus, useOCMPageConnections } from '../helpers';
import {
  replicaSetReport,
  workFeedbackFailures,
  workIssue,
  workState,
} from '../manifestwork/status';
import { replicaSetOf } from '../manifestworkreplicaset/owner';
import { missingPlacements, rolloutRows } from '../manifestworkreplicaset/Rollout';
import { delegatedScheduling, list, rootPolicyLabel } from '../map/resources';
import { completeReports } from '../placements/reports';
import { automationJobs, automationLabel } from '../policies/Automation';
import { dependencyResolver } from '../policies/Dependencies';
import {
  AddOnPlacementScore,
  AnsibleJob,
  Application,
  ApplicationSet,
  ClusterPermission,
  FleetHub,
  FleetSpoke,
  GitOpsCluster,
  ManagedCluster,
  ManagedClusterAddOn,
  ManagedClusterSet,
  ManagedClusterSetBinding,
  ManagedServiceAccount,
  ManifestWork,
  ManifestWorkReplicaSet,
  MulticlusterApplicationSetReport,
  Placement,
  PlacementDecision,
  Policy,
  PolicyAutomation,
  PolicySet,
  RegistrationRequest,
} from '../resources';
import { fleetDifferences, missingHub, spokeHub } from './FleetConfig';
import { gitOpsProblems, pullTargetCheck } from './GitOps';

export function issueSeverity(state: string) {
  return [
    'Hub reference missing',
    'Referenced hub is deleting',
    'Hub access denied',
    'Feedback sync failed',
    'Permission distribution failed',
    'Token reporting failed',
    'Cluster deletion failed',
    'GitOps operation failed',
    'Ansible job failed',
    'Missing',
    'Reconciliation issue',
    'Expired',
    'Account TTL elapsed',
    'NonCompliant',
    'Unavailable',
    'Degraded',
    'Not Applied',
    'Placement misconfigured',
    'No matching cluster set binding',
    'Placement not satisfied',
    'RolloutFailed',
    'ProgressDeadlineExceeded',
    'Progress deadline exceeded',
    ...failedInstallationStates,
  ].includes(state)
    ? 'error'
    : 'warning';
}
interface Issue {
  item: KubeObject;
  related?: KubeObject;
  since?: string;
  target?: string;
  state: string;
  reason?: string;
}
function visible<T extends KubeObject>(result: ResourceListResult<T>) {
  return (result.items ?? []).filter(i => {
    const error = hubListError(result, i.cluster);
    return !error || error.interrupted;
  });
}

function registrations(items: RegistrationRequest[]) {
  const latest = new Map<string, RegistrationRequest>();
  const pending: Issue[] = [];
  for (const item of items) {
    const target = item.metadata.labels?.[clusterLabel];
    if (!target) continue;
    if (!item.jsonData.status?.certificate) {
      if (registrationIdentity(item.jsonData, target))
        pending.push({ item, target, state: 'Pending registration CSR' });
      continue;
    }
    const key = JSON.stringify([item.cluster, target, item.jsonData.spec?.signerName]);
    const previous = latest.get(key);
    if (!previous || previous.metadata.creationTimestamp < item.metadata.creationTimestamp)
      latest.set(key, item);
  }
  return {
    pending,
    certificates: [...latest.values()].map(item => ({
      item,
      time: certificateExpiry(item.jsonData.status.certificate),
    })),
  };
}

export function placementProblems(item: Placement, bound?: Set<string>): Issue[] {
  if (item.metadata.deletionTimestamp || delegatedScheduling(item.metadata)) return [];
  const result: Issue[] = [];
  const conditions = list(item.jsonData.status?.conditions);
  const broken = conditions.find(c => c.type === 'PlacementMisconfigured' && c.status === 'True');
  const unsatisfied = conditions.find(c => c.type === 'PlacementSatisfied' && c.status === 'False');
  const requested = list<string>(item.jsonData.spec?.clusterSets);
  const missing = bound && (requested.length ? !requested.some(n => bound.has(n)) : !bound.size);
  if (broken)
    result.push({
      item,
      state: 'Placement misconfigured',
      since: broken.lastTransitionTime,
      reason: broken.message || broken.reason,
    });
  const bindingFailure =
    unsatisfied?.reason === 'NoManagedClusterSetBindings' ||
    unsatisfied?.reason === 'NoIntersection'
      ? unsatisfied
      : undefined;
  if (missing || bindingFailure)
    result.push({
      item,
      state: 'No matching cluster set binding',
      since: bindingFailure?.lastTransitionTime,
      reason: bindingFailure?.message || requested.join(', '),
    });
  else if (unsatisfied)
    result.push({
      item,
      state: 'Placement not satisfied',
      since: unsatisfied.lastTransitionTime,
      reason: unsatisfied.message || unsatisfied.reason,
    });
  return result;
}

export function boundSets(sets: ManagedClusterSet[], bindings: ManagedClusterSetBinding[]) {
  const byNamespace = new Map<string, Set<string>>();
  const scope = (item: KubeObject) => JSON.stringify([item.cluster, item.metadata.namespace]);
  const existing = new Set(
    sets
      .filter(s => !s.metadata.deletionTimestamp)
      .map(s => JSON.stringify([s.cluster, s.metadata.name]))
  );
  for (const b of bindings) {
    if (b.metadata.deletionTimestamp || !existing.has(JSON.stringify([b.cluster, b.metadata.name])))
      continue;
    const key = scope(b);
    if (!byNamespace.has(key)) byNamespace.set(key, new Set());
    byNamespace.get(key).add(b.metadata.name);
  }
  return (placement: Placement) => byNamespace.get(scope(placement)) ?? new Set<string>();
}

export function policyProblems(
  policies: Policy[],
  sets: PolicySet[],
  automations: PolicyAutomation[],
  jobs: AnsibleJob[]
) {
  const issues: Issue[] = [];
  const resolved = new Map<string, ReturnType<typeof dependencyResolver>>();
  const violations = new Map<string, Issue>();
  const pendingReports = new Map<string, Issue>();
  const suppressPending = new Set<string>();
  const blocked = new Set<string>();
  for (const item of policies) {
    if (item.metadata.deletionTimestamp || item.jsonData.spec?.disabled) continue;
    const replica = item.metadata.labels?.[rootPolicyLabel];
    const reports = list(item.jsonData.status?.status);
    // A root policy and its replicas share this, so their reports for a cluster become one issue.
    const root = replica || item.metadata.namespace + '.' + item.metadata.name;
    if (item.complianceState === 'NonCompliant') {
      const targets = replica
        ? [item.metadata.namespace]
        : reports.filter(c => c.compliant === 'NonCompliant').map(c => c.clustername);
      for (const target of targets.length ? targets : ['']) {
        const id = [item.cluster, root, target].join('/');
        const prior = violations.get(id);
        if (prior) {
          prior.related = item;
          continue;
        }
        const issue = { item, target, state: 'NonCompliant' };
        violations.set(id, issue);
        issues.push(issue);
      }
    }
    const pending = new Set(reports.filter(c => c.compliant === 'Pending').map(c => c.clustername));
    if (item.complianceState !== 'Pending' && !pending.size) continue;
    if (!resolved.has(item.cluster))
      resolved.set(item.cluster, dependencyResolver(item.cluster, policies, sets));
    const dependencies = resolved.get(item.cluster)(item);
    const transition = list(item.jsonData.status?.conditions).find(
      c => c.status === 'Pending' || (c.type === 'Pending' && c.status === 'True')
    )?.lastTransitionTime;
    if (item.complianceState === 'Pending') {
      if (replica) pending.add(item.metadata.namespace);
      else if (!pending.size) pending.add('');
    }
    const blockedClusters = new Set(
      dependencies.filter(r => r.state === 'Blocked').map(r => r.cluster)
    );
    for (const cluster of pending) {
      const id = [item.cluster, root, cluster].join('/');
      const entry = reports.find(r => r.clustername === cluster);
      const since = entry?.lastTransitionTime || transition;
      if (blockedClusters.has(cluster) || (since && Date.now() - Date.parse(since) < 600000)) {
        suppressPending.add(id);
        continue;
      }
      const previous = pendingReports.get(id);
      if (!previous || since)
        pendingReports.set(id, {
          item,
          target: cluster,
          state: 'Pending without a reported blocker',
          since,
          related: previous?.item,
        });
    }
    for (const row of dependencies) {
      if (row.state !== 'Blocked' || (!replica && !pending.has(row.cluster))) continue;
      const id = [item.cluster, root, row.cluster, row.template, row.dependency, row.required].join(
        '/'
      );
      if (blocked.has(id)) continue;
      blocked.add(id);
      issues.push({
        item,
        target: row.cluster,
        state: 'Waiting for dependencies',
        reason: [row.template, row.dependency, row.observed + ' → ' + row.required].join(' · '),
      });
    }
  }
  for (const [id, entry] of pendingReports)
    if (!suppressPending.has(id) && !violations.has(id)) issues.push(entry);
  for (const automation of automations) {
    const history = automationJobs(automation, jobs).filter(r => !r.job.metadata.deletionTimestamp);
    const lastSuccess = new Map<string, number>();
    for (const { result, targets, created, job } of history) {
      if (!/^successful$/i.test(result) || job.jsonData.status?.ansibleJobResult?.failed) continue;
      const time = Date.parse(created);
      if (!Number.isFinite(time)) continue;
      for (const target of targets)
        lastSuccess.set(target, Math.max(lastSuccess.get(target) ?? -Infinity, time));
    }
    for (const { job, result, targets, created } of history) {
      if (
        !job.jsonData.status?.ansibleJobResult?.failed &&
        !/^(failed|error|cancelled|canceled)$/i.test(result)
      )
        continue;
      const time = Date.parse(created);
      const earlier: string[] = [];
      const current: string[] = [];
      for (const target of targets) {
        if (lastSuccess.get(target) > time) earlier.push(target);
        else current.push(target);
      }
      const reason = [automation.metadata.name, result].filter(Boolean).join(' · ');
      if (current.length || !targets.length)
        issues.push({ item: job, target: current.join(', '), state: 'Ansible job failed', reason });
      if (earlier.length)
        issues.push({
          item: job,
          target: earlier.join(', '),
          state: 'Earlier Ansible job failed',
          reason: [reason, ...earlier.map(n => n + ' → successful')].join(' · '),
        });
    }
  }
  return issues;
}

function optionalResult<T extends KubeObject>(
  result: ResourceListResult<T> & { errors?: { status?: number; message: string }[] | null }
) {
  if (result.error?.status !== 404) return result;
  const error = result.errors?.find(e => e.status !== 404) ?? null;
  return { ...result, items: visible(result), error };
}

export function FleetIssues() {
  const { t } = useTranslation();
  const { clusters, label, fleetClusters = [] } = useOCMPageConnections();
  const hubs = FleetHub.useList({ clusters: fleetClusters });
  const spokes = FleetSpoke.useList({ clusters: fleetClusters });
  const now = useNow();
  const members = ManagedCluster.useList({ clusters });
  const works = ManifestWork.useList({ clusters });
  const rollouts = ManifestWorkReplicaSet.useList({ clusters });
  const placements = Placement.useList({ clusters });
  const scores = AddOnPlacementScore.useList({ clusters });
  const sets = ManagedClusterSet.useList({ clusters });
  const bindings = ManagedClusterSetBinding.useList({ clusters });
  const decisions = PlacementDecision.useList({ clusters });
  const policies = Policy.useList({ clusters });
  const policySets = PolicySet.useList({ clusters });
  const automations = PolicyAutomation.useList({ clusters });
  const active = visible(automations).filter(a => !a.metadata.deletionTimestamp);
  const jobNamespaces = new Map<string, Set<string>>();
  for (const a of active) {
    if (!jobNamespaces.has(a.cluster)) jobNamespaces.set(a.cluster, new Set());
    jobNamespaces.get(a.cluster).add(a.metadata.namespace);
  }
  const jobListOptions = {
    requests: [...jobNamespaces].map(([cluster, names]) => ({
      cluster,
      namespaces: [...names].sort(),
    })),
    labelSelector: automationLabel,
  };
  const jobs = AnsibleJob.useList(jobListOptions);
  const apps = Application.useList({ clusters });
  const appSets = ApplicationSet.useList({ clusters });
  const integrations = GitOpsCluster.useList({ clusters });
  const reports = MulticlusterApplicationSetReport.useList({ clusters });
  const addons = ManagedClusterAddOn.useList({ clusters });
  const accounts = ManagedServiceAccount.useList({ clusters });
  const ttlHubs = [
    ...new Set(
      visible(accounts)
        .filter(item => typeof item.jsonData.spec?.ttlSecondsAfterCreation === 'number')
        .map(i => i.cluster)
    ),
  ];
  const managers = useIdentityManagers(ttlHubs);
  const controllers = identityControllers(managers, works);
  const permissions = ClusterPermission.useList({ clusters });
  const requests = RegistrationRequest.useList({
    clusters,
    labelSelector: clusterLabel + ',!open-cluster-management.io/addon-name',
  });
  const { pending, certificates } = registrations(visible(requests));
  // APIs that a hub may not install, so their absence is not reported as a failure.
  const optionalSources = {
    Policy: policies,
    PolicySet: policySets,
    PolicyAutomation: automations,
    AnsibleJob: jobs,
    Application: apps,
    ApplicationSet: appSets,
    GitOpsCluster: integrations,
    MulticlusterApplicationSetReport: reports,
    ManagedServiceAccount: accounts,
    ClusterPermission: permissions,
  };
  const hubSources = {
    ManagedCluster: members,
    ManifestWork: works,
    ManifestWorkReplicaSet: rollouts,
    Placement: placements,
    AddOnPlacementScore: scores,
    ManagedClusterSetBinding: bindings,
    ManagedClusterSet: sets,
    PlacementDecision: decisions,
    ManagedClusterAddOn: addons,
    ...optionalSources,
    CertificateSigningRequest: requests,
  };
  // Disabled lists on controller-only connections have null items in Headlamp.
  const sources = {
    ...(fleetClusters.length ? { Hub: hubs, Spoke: spokes } : {}),
    ...(clusters?.length === 0 ? {} : hubSources),
  };
  const issues: Issue[] = [...pending];
  const hubItems = visible(hubs).filter(h => fleetClusters.includes(h.cluster));
  for (const item of [
    ...hubItems,
    ...visible(spokes).filter(s => fleetClusters.includes(s.cluster)),
  ]) {
    const target = item.jsonData.status?.managedClusterName;
    for (const issue of fleetDifferences(item)) issues.push({ item, target, ...issue });
    if (item.kind === 'Spoke' && hubListSettled(hubs, item.cluster)) {
      const missing = missingHub(item, hubItems, K8s.cluster.getAllowedNamespaces(item.cluster));
      const parent = spokeHub(item, hubItems);
      if (!item.metadata.deletionTimestamp && parent?.metadata.deletionTimestamp)
        issues.push({
          item,
          target,
          related: parent,
          state: 'Referenced hub is deleting',
          since: parent.metadata.deletionTimestamp,
        });
      if (missing) issues.push({ item, target, state: 'Hub reference missing', reason: missing });
    }
  }
  for (const item of visible(members)) {
    const target = item.metadata.name;
    if (item.metadata.deletionTimestamp) {
      const deleting = getConditionStatus(item.jsonData.status?.conditions, 'Deleting');
      if (deleting?.reason !== 'NoResource' || item.metadata.finalizers?.length) {
        issues.push({
          item,
          target,
          since: item.metadata.deletionTimestamp,
          state:
            deleting?.reason === 'DeletingError'
              ? 'Cluster deletion failed'
              : 'Cluster deletion pending',
          reason: [
            elapsedTime(now - Date.parse(item.metadata.deletionTimestamp)),
            deleting?.reason,
            deleting?.message,
          ]
            .filter(Boolean)
            .join(' · '),
        });
      }
      continue;
    }
    const denied = deniedByHub(item);
    const clock = clockDrift(item);
    if (clock)
      issues.push({
        item,
        target,
        state: 'Clock out of sync',
        since: clock.lastTransitionTime,
        reason: clock.message || clock.reason,
      });
    const available = getConditionStatus(
      item.jsonData.status?.conditions,
      'ManagedClusterConditionAvailable'
    );
    if (denied)
      issues.push({
        item,
        target,
        state: 'Hub access denied',
        since: denied.lastTransitionTime,
        reason: denied.message || denied.reason,
      });
    else if (!item.jsonData.spec?.hubAcceptsClient)
      issues.push({ item, target, state: 'Awaiting hub acceptance' });
    else if (available?.status !== 'True')
      issues.push({
        item,
        target,
        state: available?.status === 'False' ? 'Unavailable' : 'Connection unknown',
        since: available?.lastTransitionTime,
        reason: available?.message || available?.reason,
      });
  }
  const byOwner = new Map<string, ManifestWork[]>();
  const byNamespace = new Map<string, PlacementDecision[]>();
  const boundByNamespace = boundSets(visible(sets), visible(bindings));
  const visiblePlacements = visible(placements);
  for (const p of visiblePlacements) {
    const allowed = K8s.cluster.getAllowedNamespaces(p.cluster);
    const bound =
      !namespaceAllowed(allowed, p.metadata.namespace) ||
      !hubListSettled(sets, p.cluster) ||
      !hubListSettled(bindings, p.cluster)
        ? undefined
        : boundByNamespace(p);
    issues.push(...placementProblems(p, bound));
  }
  for (const score of visible(scores)) {
    const until = score.jsonData.status?.validUntil;
    if (!score.metadata.deletionTimestamp && Date.parse(until) <= now)
      issues.push({
        item: score,
        state: 'Placement score expired',
        since: until,
        target: score.metadata.namespace,
        reason: [
          until,
          ...visiblePlacements
            .filter(p => p.cluster === score.cluster && !p.metadata.deletionTimestamp)
            .flatMap(p =>
              list(p.jsonData.spec?.prioritizerPolicy?.configurations)
                .filter(
                  c =>
                    c.scoreCoordinate?.addOn?.resourceName === score.metadata.name && c.weight !== 0
                )
                .map(
                  c =>
                    p.metadata.namespace +
                    '/' +
                    p.metadata.name +
                    ' · ' +
                    c.scoreCoordinate.addOn.scoreName +
                    ' × ' +
                    (c.weight ?? 1)
                )
            ),
        ].join(' / '),
      });
  }
  for (const item of completeReports(visiblePlacements, visible(decisions))) {
    const key = JSON.stringify([item.cluster, item.metadata.namespace]);
    if (!byNamespace.has(key)) byNamespace.set(key, []);
    byNamespace.get(key).push(item);
  }
  for (const item of visible(works)) {
    const owner = replicaSetOf(item);
    if (owner) {
      const key = JSON.stringify([item.cluster, owner.namespace, owner.name]);
      if (!byOwner.has(key)) byOwner.set(key, []);
      byOwner.get(key).push(item);
    }
    const state = workState(item.jsonData);
    if (state === 'Deleting') continue;
    for (const reason of workFeedbackFailures(item.jsonData)) {
      issues.push({ item, target: item.metadata.namespace, state: 'Feedback sync failed', reason });
    }
    if (state === 'Complete' || state === 'Available' || state === 'Progressing') continue;
    const issue = workIssue(item.jsonData);
    issues.push({
      item,
      target: item.metadata.namespace,
      state,
      since: issue?.lastTransitionTime,
      reason: issue?.message || issue?.reason,
    });
  }
  for (const item of visible(rollouts)) {
    const { namespace, name } = item.metadata;
    const conditions = ['PlacementVerified', 'PlacementRolledOut', 'ManifestworkApplied']
      .map(type => replicaSetReport(item.jsonData, type))
      .filter(Boolean);
    if (
      hubListSettled(works, item.cluster) &&
      hubListSettled(decisions, item.cluster) &&
      hubListSettled(placements, item.cluster) &&
      !item.metadata.deletionTimestamp
    ) {
      const rows = rolloutRows(
        item,
        byOwner.get(JSON.stringify([item.cluster, namespace, name])) ?? [],
        byNamespace.get(JSON.stringify([item.cluster, namespace])) ?? [],
        now,
        K8s.cluster.getAllowedNamespaces(item.cluster),
        missingPlacements(item, visiblePlacements)
      );
      const invalid = rows.filter(r => r.wait === 'Missing or invalid decision group index');
      if (invalid.length)
        issues.push({
          item,
          state: invalid[0].wait,
          reason: [...new Set(invalid.map(r => r.placement))].join(', '),
        });
      const stalled = rows.filter(
        r =>
          r.timing?.reason === 'Progress deadline exceeded' ||
          (r.timing?.failed && (r.wait === 'Canary failed' || r.wait === 'Max failures exceeded'))
      );
      if (stalled.length) {
        const reasons = new Set(
          stalled
            .flatMap(r => [r.wait, r.timing?.reason])
            .filter(r => r && r !== 'Progress deadline')
        );
        issues.push({
          item,
          state: stalled.some(r => r.wait === 'Canary failed' || r.wait === 'Max failures exceeded')
            ? 'RolloutFailed'
            : 'Progress deadline exceeded',
          target: [...new Set(stalled.map(r => r.clusterName))].join(', '),
          reason: [...reasons].map(r => t(r)).join(' · '),
        });
      }
    }
    const problem = conditions.find(
      ({ condition: c }) =>
        c.status !== 'True' &&
        !(c.type === 'PlacementRolledOut' && c.reason === 'Progressing' && !c.message) &&
        !(c.type === 'ManifestworkApplied' && c.reason === 'Processing')
    );
    if (
      problem ||
      (conditions.some(c => c.condition.type === 'ManifestworkApplied') && item.summary.degraded)
    )
      issues.push({
        item,
        state: problem?.condition.reason || 'Degraded',
        since: problem?.condition.lastTransitionTime,
        reason: [
          problem && !problem.current && t('Last report (generation unknown)'),
          problem?.condition.message,
        ]
          .filter(Boolean)
          .join(' · '),
      });
  }
  issues.push(
    ...policyProblems(
      visible(policies),
      visible(policySets),
      active,
      visible(jobs).filter(j => jobNamespaces.get(j.cluster)?.has(j.metadata.namespace))
    )
  );
  issues.push(
    ...gitOpsProblems(
      visible(apps),
      visible(works),
      visible(appSets),
      visible(reports),
      visible(integrations),
      pullTargetCheck(members, works)
    )
  );
  for (const item of visible(addons)) {
    const { state, reason: issue } = installationHealth(item.jsonData.status);
    if (state !== 'Available') {
      issues.push({
        item,
        target: item.metadata.namespace,
        state,
        since: issue?.lastTransitionTime,
        reason: issue?.message || issue?.reason,
      });
    }
  }
  for (const { item, time } of certificates) {
    const state = expiryState(time, now);
    if (state)
      issues.push({ item, target: item.metadata.labels?.[clusterLabel], state, reason: time });
  }
  for (const item of visible(permissions)) {
    for (const reason of permissionStatus(item.jsonData).problems)
      issues.push({
        item,
        target: item.metadata.namespace,
        state: 'Permission distribution failed',
        reason,
      });
  }
  for (const item of visible(accounts)) {
    if (item.metadata.deletionTimestamp) continue;
    const failure = tokenFailure(item);
    if (failure)
      issues.push({
        item,
        target: item.metadata.namespace,
        state: 'Token reporting failed',
        reason: [
          failure,
          item.jsonData.status?.tokenSecretRef?.lastRefreshTimestamp &&
            t('Last refresh') + ' · ' + item.jsonData.status.tokenSecretRef.lastRefreshTimestamp,
        ]
          .filter(Boolean)
          .join(' · '),
      });
    const { time, state, refresh } = tokenTiming(item, now);
    if (state && !(failure && state === 'Token refresh overdue'))
      issues.push({
        item,
        target: item.metadata.namespace,
        state,
        reason: [
          state === 'Token refresh overdue' && t('Expected refresh') + ' · ' + refresh,
          t('Token expiry') + ' · ' + time,
        ]
          .filter(Boolean)
          .join(' / '),
      });
    const deadline = accountDeadline(item.jsonData);
    const eligibility = expiryState(deadline, now);
    if (!deadline) continue;
    const { enabled } = controllers(item.cluster, item.metadata.namespace);
    if (enabled === false || eligibility)
      issues.push({
        item,
        target: item.metadata.namespace,
        state:
          enabled === false
            ? 'Account TTL inactive'
            : eligibility === 'Expired'
            ? 'Account TTL elapsed'
            : 'Account TTL within 7 days',
        reason:
          deadline +
          ' · EphemeralIdentity · ' +
          (enabled === undefined ? t('Unknown') : enabled ? t('Enabled') : t('Disabled')),
      });
  }
  const sourcesByKind = Object.entries(sources)
    // Without an active automation there is no namespace to request jobs from.
    .filter(([resource]) => resource !== 'AnsibleJob' || jobNamespaces.size)
    .map(([resource, source]) => {
      const result = resource in optionalSources ? optionalResult<KubeObject>(source) : source;
      return {
        resource,
        error: result.error,
        warning: watchWarning(result),
        loading: isResourceListLoading(result),
        hasData: !!result.items?.length,
      };
    });
  const incomplete = sourcesByKind.some(r => r.error || r.warning || r.loading);
  return (
    <SectionBox title={t('Fleet Issues')}>
      {sourcesByKind.map(({ resource, error, warning, loading, hasData }) => (
        <div key={resource}>
          {warning && <ResourceErrorNotice resource={resource} error={warning} />}
          {error ? (
            <ResourceErrorNotice resource={resource} error={error} hasData={hasData} />
          ) : loading && !warning ? (
            <div>
              {resource} · {t('Loading…')}
            </div>
          ) : null}
        </div>
      ))}
      {!!clusters?.length && (
        <p>
          {t(
            'Retained CSRs show issuance history. They cannot confirm which certificate the agent currently uses.'
          )}
        </p>
      )}
      <Expandable title={t('Collection coverage')}>
        <SimpleTable
          data={Object.entries(sources).flatMap(([kind, result]) =>
            (kind === 'Hub' || kind === 'Spoke' ? fleetClusters : clusters ?? []).map(hub => {
              const error = hubListError(result, hub);
              const status =
                kind === 'AnsibleJob' && !jobNamespaces.has(hub)
                  ? t('Not requested')
                  : error?.interrupted
                  ? t('Reconnecting')
                  : error?.status === 404
                  ? t('API unavailable')
                  : error?.status === 403
                  ? t('Access denied')
                  : error?.status === 401
                  ? t('Sign in required')
                  : error
                  ? t('Read failed')
                  : hubListState(result, hub) === 'ready'
                  ? t('Loaded')
                  : t('Loading');
              return { hub, kind, status };
            })
          )}
          columns={[
            { label: t('Connection'), getter: r => label(r.hub) },
            { label: t('Kind'), getter: r => r.kind },
            { label: t('Status'), getter: r => r.status },
          ]}
        />
      </Expandable>
      <IssueTable issues={issues} now={now} incomplete={incomplete} />
    </SectionBox>
  );
}

/** The filters and the table, so typing a filter does not collect the issues again. */
function IssueTable({
  issues,
  now,
  incomplete,
}: {
  issues: Issue[];
  now: number;
  incomplete: boolean;
}) {
  const { t } = useTranslation();
  const { label, fleetClusters = [] } = useOCMPageConnections();
  const [filter, setFilter] = useState('');
  const location = useLocation();
  const history = useHistory();
  const query = new URLSearchParams(location.search);
  const fields = [
    { key: 'ocmIssueHub', label: t('Hub'), read: (r: Issue) => [r.item.cluster], display: label },
    {
      key: 'ocmIssueCluster',
      label: t('Managed Cluster'),
      read: (r: Issue) => r.target?.split(/,\s*/).filter(Boolean) ?? [],
      display: (s: string) => s,
    },
    {
      key: 'ocmIssueSeverity',
      label: t('Severity'),
      read: (r: Issue) => [issueSeverity(r.state)],
      display: (s: string) => (s === 'error' ? t('Error') : t('Warning')),
    },
    {
      key: 'ocmIssueKind',
      label: t('Kind'),
      read: (r: Issue) => [r.item.kind],
      display: (s: string) => s,
    },
  ].map(f => ({ ...f, values: query.getAll(f.key) }));
  function update(key: string, values: string[]) {
    const next = new URLSearchParams(location.search);
    next.delete(key);
    for (const value of values) next.append(key, value);
    history.push({ ...location, search: next.toString() });
  }
  const oldestFirst = query.get('ocmIssueOrder') === 'oldest';
  const shown = issues
    .filter(issue =>
      fields.every(f => !f.values.length || f.read(issue).some(value => f.values.includes(value)))
    )
    .filter(({ item, target, state, reason }) =>
      [
        label(item.cluster),
        target,
        item.kind,
        item.metadata.namespace,
        item.metadata.name,
        t(state),
        reason,
      ]
        .join(' ')
        .toLowerCase()
        .includes(filter.trim().toLowerCase())
    );
  if (oldestFirst) shown.sort((a, b) => issueTime(a, now) - issueTime(b, now));
  return (
    <>
      <Box sx={{ display: 'flex', alignItems: 'flex-end', flexWrap: 'wrap', gap: 1.5, my: 2 }}>
        {fields.map(f => (
          <TextField
            key={f.key}
            size="small"
            select
            label={f.label}
            sx={{ minWidth: 155, maxWidth: 300, flex: '1 1 155px' }}
            value={f.values}
            SelectProps={{ multiple: true }}
            onChange={e =>
              update(
                f.key,
                typeof e.target.value === 'string' ? e.target.value.split(',') : e.target.value
              )
            }
          >
            {[...new Set([...f.values, ...issues.flatMap(f.read)])].sort().map(value => (
              <MenuItem key={value} value={value}>
                {f.display(value)}
              </MenuItem>
            ))}
          </TextField>
        ))}
        <TextField
          label={t('Filter issues')}
          value={filter}
          onChange={e => setFilter(e.target.value)}
          size="small"
          sx={{ flex: '1 1 160px' }}
        />
        <Button
          aria-pressed={oldestFirst}
          variant={oldestFirst ? 'contained' : 'text'}
          onClick={() => update('ocmIssueOrder', oldestFirst ? [] : ['oldest'])}
        >
          {t('Longest first')}
        </Button>
        <Button disabled={!shown.length} onClick={() => downloadIssues(shown, now)}>
          {t('Export filtered CSV')}
        </Button>
      </Box>
      <SimpleTable
        data={shown}
        emptyMessage={incomplete ? t('Results are incomplete.') : t('No matching issues.')}
        columns={[
          {
            label: fleetClusters.length ? t('Connection') : t('Hub'),
            getter: r => label(r.item.cluster),
          },
          { label: t('Managed Cluster'), getter: r => r.target || '-' },
          { label: t('Kind'), getter: r => r.item.kind },
          {
            label: t('Resource'),
            getter: ({ item, target, related }) =>
              item.kind === 'Hub' || item.kind === 'Spoke' ? (
                namespacedObjectLink(item)
              ) : item.kind === 'CertificateSigningRequest' ? (
                <>
                  <ManagedClusterLink hub={item.cluster} name={target} /> · {item.metadata.name}
                </>
              ) : [
                  'AddOnPlacementScore',
                  'Application',
                  'MulticlusterApplicationSetReport',
                  'AnsibleJob',
                ].includes(item.kind) ? (
                objectLink(item)
              ) : item.kind === 'ManagedClusterAddOn' ? (
                <AddOnLink hub={item.cluster} name={item.metadata.name} />
              ) : (
                <>
                  <Link kubeObject={item}>
                    {[item.metadata.namespace, item.metadata.name].filter(Boolean).join('/')}
                  </Link>
                  {related && (
                    <>
                      {' '}
                      ·{' '}
                      <Link kubeObject={related}>
                        {related.metadata.namespace}/{related.metadata.name}
                      </Link>
                    </>
                  )}
                </>
              ),
          },
          {
            label: t('Status'),
            getter: r => <StatusLabel status={issueSeverity(r.state)}>{t(r.state)}</StatusLabel>,
          },
          {
            label: t('Elapsed'),
            getter: r =>
              Number.isFinite(issueTime(r, now)) ? (
                <time dateTime={r.since} title={r.since}>
                  {elapsedTime(now - issueTime(r, now))}
                </time>
              ) : (
                t('Unknown')
              ),
          },
          { label: t('Reason'), getter: r => r.reason || '-' },
        ]}
      />
    </>
  );
}

function issueTime(issue: Issue, now: number) {
  const time = Date.parse(issue.since);
  return time <= now ? time : Infinity;
}
export function issuesCsv(rows: Issue[], now: number) {
  const headers = [
    'connection',
    'target',
    'kind',
    'namespace',
    'name',
    'uid',
    'severity',
    'state',
    'since',
    'observedAt',
  ];
  return (
    '\ufeff' +
    [
      headers,
      ...rows.map(row => [
        row.item.cluster,
        row.target,
        row.item.kind,
        row.item.metadata.namespace,
        row.item.metadata.name,
        row.item.metadata.uid,
        issueSeverity(row.state),
        row.state,
        Number.isFinite(issueTime(row, now)) ? new Date(issueTime(row, now)).toISOString() : '',
        new Date(now).toISOString(),
      ]),
    ]
      .map(fields =>
        fields
          .map(value => {
            const text = String(value ?? '');
            return (
              '"' + (/^\s*[=+@-]|^[\t\r\n]/.test(text) ? "'" : '') + text.replace(/"/g, '""') + '"'
            );
          })
          .join(',')
      )
      .join('\r\n')
  );
}
function downloadIssues(rows: Issue[], now: number) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(
    new Blob([issuesCsv(rows, now)], { type: 'text/csv;charset=utf-8' })
  );
  link.download = 'ocm-issues.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
