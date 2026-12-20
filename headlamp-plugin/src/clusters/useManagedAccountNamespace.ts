import { readableItems, scopedList } from '../common/ResourceState';
import { ManagedClusterAddOn } from '../resources';
import { managedAccountNamespace } from './permissions';

/** The spoke namespace of a cluster's managed-serviceaccount accounts, as its add-on reports it. */
export function useManagedAccountNamespace(cluster: string, namespace: string, enabled = true) {
  const addons = scopedList(
    ManagedClusterAddOn.useList({
      clusters: enabled ? [cluster] : [],
      namespace,
      fieldSelector: 'metadata.name=managed-serviceaccount',
    }),
    enabled ? cluster : undefined
  );
  return {
    agentNamespace: managedAccountNamespace(readableItems(addons), cluster, namespace),
    error: addons.error,
  };
}
