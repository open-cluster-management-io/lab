type Spec = Record<string, any>;

export function clusterBindings(spec: Spec): Spec[] {
  if (Array.isArray(spec.clusterRoleBindings) && spec.clusterRoleBindings.length)
    return spec.clusterRoleBindings;
  return spec.clusterRoleBinding ? [spec.clusterRoleBinding] : [];
}

function hasBindings(spec: Spec) {
  return (
    clusterBindings(spec).length > 0 ||
    (Array.isArray(spec.roleBindings) && spec.roleBindings.length > 0)
  );
}

export function permissionDraftProblem(spec: Spec) {
  if (!hasBindings(spec))
    return 'Add a RoleBinding or ClusterRoleBinding to distribute permissions.';
  const bindings = Array.isArray(spec.roleBindings) ? spec.roleBindings : [];
  for (const resource of [...(Array.isArray(spec.roles) ? spec.roles : []), ...bindings]) {
    if (!!resource?.namespace === !!resource?.namespaceSelector)
      return 'Specify either namespace or namespaceSelector for each Role and RoleBinding.';
  }
  const clusterRoleBindings = clusterBindings(spec);
  for (const binding of [...clusterRoleBindings, ...bindings]) {
    const subjects =
      Array.isArray(binding?.subjects) && binding.subjects.length
        ? binding.subjects
        : [binding?.subject];
    if (subjects.some(s => !s?.kind || typeof s.name !== 'string' || !s.name.trim()))
      return 'Specify the subject kind and name for each binding.';
    if (
      subjects.some(
        s =>
          s.kind === 'ManagedServiceAccount' &&
          s.apiGroup !== 'authentication.open-cluster-management.io'
      )
    )
      return 'ManagedServiceAccount requires apiGroup authentication.open-cluster-management.io.';
    const ref = binding.roleRef;
    if (
      clusterRoleBindings.includes(binding) &&
      ref &&
      (ref.kind !== 'ClusterRole' ||
        ref.apiGroup !== 'rbac.authorization.k8s.io' ||
        !ref.name?.trim?.())
    )
      return 'Specify a named ClusterRole in rbac.authorization.k8s.io for a ClusterRoleBinding.';
    if (
      clusterRoleBindings.includes(binding) &&
      subjects.some(s => s.kind === 'ServiceAccount' && !s.namespace)
    )
      return 'Specify the namespace of each ServiceAccount in a ClusterRoleBinding.';
  }
  for (const binding of bindings) {
    if (!binding.roleRef?.kind) return 'Specify the role kind for each RoleBinding.';
    if (!binding.namespaceSelector && !!binding.roleRef.name !== !!binding.roleRef.apiGroup)
      return 'Specify both roleRef.name and roleRef.apiGroup or omit both to use the generated role.';
  }
  return;
}

interface PermissionData {
  metadata?: { name: string; deletionTimestamp?: string };
  spec?: Spec;
  status?: {
    conditions?: {
      type: string;
      status: string;
      reason?: string;
      message?: string;
      lastTransitionTime?: string;
    }[];
    resourceStatus?: Record<
      string,
      {
        namespace?: string;
        name?: string;
        condition?: { type: string; status: string; reason?: string; message?: string }[];
      }[]
    >;
  };
}

const kinds = {
  roles: 'Role',
  roleBindings: 'RoleBinding',
  clusterRoles: 'ClusterRole',
  clusterRoleBindings: 'ClusterRoleBinding',
};

export function permissionStatus(data: PermissionData) {
  const reported = data.status?.conditions ?? [];
  const latestWork = reported.find(c => c.type === 'AppliedRBACManifestWork');
  // The controller merges conditions. A corrected spec does not clear a previous Validation failure.
  const validation = reported.find(c => c.type === 'Validation' && c.status === 'False');
  const corrected =
    validation?.reason === 'FailedValidationNoBindingsDefined' &&
    data.spec &&
    hasBindings(data.spec);
  const workTime = Date.parse(latestWork?.lastTransitionTime ?? '');
  const validationTime = Date.parse(validation?.lastTransitionTime ?? '');
  const namespaceRecovered =
    validation?.reason === 'FailedValidationNotInManagedClusterNamespace' &&
    workTime > validationTime;
  const blocked = !!validation && !corrected && !namespaceRecovered;
  const applied = blocked || (corrected && workTime < validationTime) ? undefined : latestWork;
  const pending =
    (!applied && !!corrected) ||
    (applied?.status === 'False' && applied.reason === 'ApplyRBACManifestWorkNotComplete');
  // Generation failures leave the previous Work and its resource statuses in place.
  const stale =
    blocked ||
    pending ||
    (applied?.status === 'False' && applied.reason === 'FailedBuildManifestWork');
  const conditions = reported.filter(c => {
    if (c === validation) return blocked;
    if (c === latestWork) return !!applied;
    if (['ValidateRolesExist', 'ValidateClusterRolesExist'].includes(c.type))
      return !stale && data.spec?.validate;
    return true;
  });
  const resources = stale ? undefined : data.status?.resourceStatus;
  const failures = Object.entries(kinds).flatMap(([key, kind]) =>
    (resources?.[key] ?? []).flatMap(row =>
      (row.condition ?? [])
        .filter(c => c.type === 'Applied' && c.status === 'False')
        .map(c =>
          [[kind, row.namespace, row.name].filter(Boolean).join('/'), c.reason, c.message]
            .filter(Boolean)
            .join(' · ')
        )
    )
  );
  const general = conditions
    .filter(
      c =>
        c.status === 'False' &&
        (['Validation', 'ValidateRolesExist', 'ValidateClusterRolesExist'].includes(c.type) ||
          (c === applied && !failures.length && !pending))
    )
    .map(c => [c.type, c.reason, c.message].filter(Boolean).join(' · '));
  const problems = data.metadata?.deletionTimestamp ? [] : [...new Set([...failures, ...general])];
  return { pending, problems, resources, conditions, applied: applied?.status === 'True' };
}
