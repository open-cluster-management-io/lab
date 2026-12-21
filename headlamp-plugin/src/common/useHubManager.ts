import { isHostedMode } from '../map/resources';
import { ClusterManager } from '../resources';
import { scopedList } from './ResourceState';

// A hosted manager configures a different API server. Only use an unambiguous local manager.
export function useHubManager(hub: string) {
  const result = scopedList(ClusterManager.useList({ clusters: hub ? [hub] : [] }));
  if (result.error || result.isFetching) return;
  const managers = result.items?.filter(
    manager =>
      manager.cluster === hub &&
      !manager.metadata.deletionTimestamp &&
      !isHostedMode(manager.jsonData.spec?.deployOption?.mode)
  );
  if (managers?.length === 1) return managers[0];
}

export function gateEnabled(
  manager: ClusterManager | undefined,
  component: 'workConfiguration' | 'placementConfiguration' | 'registrationConfiguration',
  feature: string
) {
  if (!manager) return;
  const gates = manager.jsonData.spec?.[component]?.featureGates ?? [];
  const gate = gates.find(g => g.feature === feature);
  if (gate) return gate.mode === 'Enable';
  // The default for ManifestWorkReplicaSet differs between OCM releases.
  if (feature === 'ManifestWorkReplicaSet') return;
  return feature === 'ResourceCleanup';
}
