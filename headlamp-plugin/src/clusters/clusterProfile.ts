export const inventoryGroup = 'multicluster.x-k8s.io';
export const clusterProfileResource = 'clusterprofiles';
export const clusterLabel = 'open-cluster-management.io/cluster-name';
export const managerLabel = 'x-k8s.io/cluster-manager';
const managerValue = 'open-cluster-management';

export function clusterProfileSelector(spokeName: string) {
  return `${managerLabel}=${managerValue},${clusterLabel}=${spokeName}`;
}

/** Whether a ClusterProfile's labels say that Open Cluster Management publishes it. */
export function isOCMManagedProfile(labels?: Record<string, string>) {
  return labels?.[managerLabel] === managerValue;
}

// The published SDK predates the discoveryOrigin metadata.
export interface ClusterDiscoveryOrigin {
  cluster: string;
  resource: {
    apiVersion: string;
    plural: string;
    namespace: string;
    name: string;
    uid: string;
  };
  entryKey: string;
}

export function isClusterProfileOrigin(
  origin: ClusterDiscoveryOrigin | undefined,
  hub: string
): origin is ClusterDiscoveryOrigin {
  if (!origin?.cluster || origin.cluster !== hub) return false;
  const { resource } = origin;
  return (
    resource?.plural === clusterProfileResource &&
    resource.apiVersion?.startsWith(`${inventoryGroup}/`) &&
    !!resource.namespace &&
    !!resource.name &&
    !!resource.uid
  );
}
