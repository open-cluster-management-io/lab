import { apiGroup, workGroup } from '../map/resources';

export const workloadPaths = [
  { group: 'argoproj.io', resource: 'rollouts', kind: 'Rollout', child: 'ReplicaSet' },
  { group: 'apps', resource: 'deployments', kind: 'Deployment', child: 'ReplicaSet' },
  { group: 'apps', resource: 'replicasets', kind: 'ReplicaSet', child: 'Pod' },
  { group: 'apps', resource: 'statefulsets', kind: 'StatefulSet', child: 'Pod' },
  { group: 'apps', resource: 'daemonsets', kind: 'DaemonSet', child: 'Pod' },
  { group: 'batch', resource: 'cronjobs', kind: 'CronJob', child: 'Job' },
  { group: 'batch', resource: 'jobs', kind: 'Job', child: 'Pod' },
] as const;
export type WorkloadPath = (typeof workloadPaths)[number];

export function workloadPath({ group, resource }: { group?: string; resource?: string }) {
  return workloadPaths.find(p => p.group === group && p.resource === resource);
}

export function workloadParent(
  childKind: string,
  owner: { apiVersion: string; kind: string; controller?: boolean }
) {
  return (
    owner.controller &&
    workloadPaths.find(
      p => p.child === childKind && p.kind === owner.kind && p.group === apiGroup(owner.apiVersion)
    )
  );
}

export function workOwner(ref: { apiVersion: string; kind: string }) {
  return ref.kind === 'AppliedManifestWork' && apiGroup(ref.apiVersion) === workGroup;
}

export function appliedIdentity(
  reportedUid: string | undefined,
  live: { uid?: string; ownerReferences?: { apiVersion: string; kind: string; uid?: string }[] },
  workUid: string
) {
  if (reportedUid) return reportedUid === live.uid ? 'verified' : 'replaced';
  return workUid && live.ownerReferences?.some(o => workOwner(o) && o.uid === workUid)
    ? 'verified'
    : 'candidate';
}
