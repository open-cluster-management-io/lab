import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { installNamespace } from '../addons/configuration';
import { namespaceAllowed } from '../common/namespaces';
import { list, matchesSelector } from '../map/resources';
import type { ClusterPermission, ManagedClusterAddOn, ManifestWork } from '../resources';
import { clusterBindings } from './permissionStatus';

function bindingSubjects(row: Record<string, any>) {
  return row.subjects?.length ? list(row.subjects) : list([row.subject]);
}

/** The form in which intended and delivered subjects are shown and compared. */
export const subjectPath = (subject: Record<string, any>) =>
  [subject.kind, subject.namespace, subject.name].filter(Boolean).join('/');

export function permissionRows(spec: Record<string, any>, owner: string) {
  return [
    ...list([spec.clusterRole]).map(r => ({ kind: 'ClusterRole', r })),
    ...list(spec.roles).map(r => ({ kind: 'Role', r })),
    ...clusterBindings(spec)
      .filter(Boolean)
      .map(r => ({
        kind: 'ClusterRoleBinding',
        r,
      })),
    ...list(spec.roleBindings).map(r => ({ kind: 'RoleBinding', r })),
  ].map(({ kind, r }) => {
    const principals = bindingSubjects(r).map(s =>
      kind === 'RoleBinding' && r.namespace && s.kind === 'ServiceAccount' && !s.namespace
        ? { ...s, namespace: r.namespace }
        : s
    );
    // For selector-based RoleBindings the controller names both objects after the permission.
    const bySelector = kind === 'RoleBinding' && r.namespaceSelector;
    const roleKind = r.roleRef?.kind || (kind === 'ClusterRoleBinding' ? 'ClusterRole' : undefined);
    const roleName = bySelector ? owner : r.roleRef?.name || owner;
    return {
      kind,
      selector: r.namespaceSelector,
      scope:
        r.namespace ||
        (r.namespaceSelector ? K8s.labelSelectorToQuery(r.namespaceSelector) || '*' : '-'),
      name: bySelector ? owner : r.name || owner,
      subjects: principals.map(subjectPath).join(', '),
      principals,
      reference: roleKind ? roleKind + '/' + roleName : '',
      rules: list(r.rules),
    };
  });
}

export function managedAccountNames(rows: ReturnType<typeof permissionRows>) {
  return [
    ...new Set(
      rows
        .flatMap(r => r.principals.filter(isManagedAccount).map(s => s.name as string))
        .filter(Boolean)
    ),
  ];
}

export interface Account {
  namespace: string;
  name: string;
}

export function executorBindings(
  rows: ReturnType<typeof permissionRows>,
  account: Account,
  addonNamespace?: string
) {
  const { namespace, name } = account;
  if (!namespace || !name) return [];
  return rows.filter(row =>
    row.principals.some(s => {
      if (isManagedAccount(s))
        return !!addonNamespace && addonNamespace === namespace && name === s.name;
      if (s.kind === 'ServiceAccount') return s.namespace === namespace && s.name === name;
      if (s.kind === 'User') return s.name === 'system:serviceaccount:' + namespace + ':' + name;
      return (
        s.kind === 'Group' &&
        [
          'system:authenticated',
          'system:serviceaccounts',
          'system:serviceaccounts:' + namespace,
        ].includes(s.name)
      );
    })
  );
}

export function isManagedAccount(subject: Record<string, any>) {
  return (
    subject.kind === 'ManagedServiceAccount' &&
    subject.apiGroup === 'authentication.open-cluster-management.io'
  );
}

export function managedAccountNamespace(
  addons: ManagedClusterAddOn[],
  cluster: string,
  namespace: string
) {
  const addon = addons.find(
    a =>
      a.cluster === cluster &&
      a.metadata.namespace === namespace &&
      a.metadata.name === 'managed-serviceaccount' &&
      !a.metadata.deletionTimestamp
  );
  return addon && installNamespace(addon);
}

export function permissionOwner(work: ManifestWork) {
  return work.metadata.ownerReferences?.find(
    ref =>
      ref.controller &&
      ref.kind === 'ClusterPermission' &&
      ref.apiVersion?.split('/')[0] === 'rbac.open-cluster-management.io' &&
      ref.uid &&
      ref.name
  );
}

export function ownedPermissionWorks(item: ClusterPermission, works: ManifestWork[]) {
  return works.filter(work => {
    if (work.cluster !== item.cluster || work.metadata.namespace !== item.metadata.namespace)
      return false;
    const owner = permissionOwner(work);
    return !!owner && owner.uid === item.metadata.uid && owner.name === item.metadata.name;
  });
}

export function expandBindings(
  rows: ReturnType<typeof permissionRows>,
  namespaces: {
    metadata: { name: string; labels?: Record<string, string>; deletionTimestamp?: string };
  }[],
  allowed: string[] | undefined
) {
  return rows.flatMap(row =>
    !row.selector
      ? [row]
      : namespaces
          .filter(
            ns =>
              allowed &&
              namespaceAllowed(allowed, ns.metadata.name) &&
              !ns.metadata.deletionTimestamp &&
              matchesSelector(ns.metadata.labels ?? {}, row.selector)
          )
          .map(ns => {
            const scope = ns.metadata.name;
            const principals = row.principals.map(s =>
              s.kind === 'ServiceAccount' && !s.namespace ? { ...s, namespace: scope } : s
            );
            return { ...row, scope, principals, subjects: principals.map(subjectPath).join(', ') };
          })
  );
}
