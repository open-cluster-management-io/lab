/**
 * The label OCM puts on each ManifestWork that a ManifestWorkReplicaSet created, with the value
 * `<namespace>.<name>`. OCM 1.4 deprecated it but still sets it when the value fits in a label.
 */
export const replicaSetLabel = 'work.open-cluster-management.io/manifestworkreplicaset';
export const replicaSetOwnerAnnotation =
  'work.open-cluster-management.io/manifestworkreplicaset-owner';

/** The ManifestWorkReplicaSet that created a ManifestWork, if any. */
export function replicaSetOf(work: {
  metadata: { labels?: Record<string, string>; annotations?: Record<string, string> };
}): { namespace: string; name: string } | undefined {
  const owner = work.metadata.annotations?.[replicaSetOwnerAnnotation];
  if (owner !== undefined) {
    const parts = owner.split('/');
    if (parts.length === 2 && parts.every(Boolean)) return { namespace: parts[0], name: parts[1] };
    return undefined;
  }
  const value = work.metadata.labels?.[replicaSetLabel];
  // A namespace cannot contain a dot, so the first one ends it.
  const dot = value?.indexOf('.') ?? -1;
  if (!value || dot <= 0) return undefined;
  return { namespace: value.slice(0, dot), name: value.slice(dot + 1) };
}

/** Whether this ManifestWorkReplicaSet created the ManifestWork. */
export function createdByReplicaSet(
  work: Parameters<typeof replicaSetOf>[0],
  namespace: string,
  name: string
) {
  const owner = replicaSetOf(work);
  return owner?.namespace === namespace && owner?.name === name;
}

export const workPlacementLabel = 'work.open-cluster-management.io/placementname';
