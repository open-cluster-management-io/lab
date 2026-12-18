import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useMemo } from 'react';
import {
  ClusterDiscoveryOrigin,
  clusterProfileResource,
  clusterProfileSelector,
  inventoryGroup,
  isClusterProfileOrigin,
} from './clusterProfile';

class ClusterProfile extends K8s.cluster.KubeObject {
  static kind = 'ClusterProfile';
  static apiName = clusterProfileResource;
  static apiVersion = `${inventoryGroup}/v1alpha1`;
  static isNamespaced = true;
}

interface HeadlampClusterForSpoke {
  name: string;
  namespace: string;
  provider: string;
}

export function useHeadlampClustersForSpoke(hub: string, spokeName: string) {
  const configuredClusters = K8s.useClustersConf();
  const { candidates, requests } = useMemo(() => {
    const candidates: { name: string; origin: ClusterDiscoveryOrigin }[] = [];
    const namespaces = new Set<string>();

    for (const cluster of Object.values(configuredClusters ?? {})) {
      const origin = cluster.meta_data?.discoveryOrigin;
      if (!isClusterProfileOrigin(origin, hub)) continue;

      candidates.push({ name: cluster.name, origin });
      namespaces.add(origin.resource.namespace);
    }

    return {
      candidates,
      requests: namespaces.size > 0 ? [{ cluster: hub, namespaces: [...namespaces].sort() }] : [],
    };
  }, [configuredClusters, hub]);

  const listOptions = {
    requests,
    labelSelector: clusterProfileSelector(spokeName),
  };
  const { items } = ClusterProfile.useList(listOptions);

  return useMemo<HeadlampClusterForSpoke[]>(() => {
    const profilesByUid = new Map((items ?? []).map(profile => [profile.metadata.uid, profile]));
    const headlampClusters = candidates.flatMap(({ name, origin }) => {
      const { resource } = origin;
      const profile = profilesByUid.get(resource.uid);
      if (
        profile?.cluster !== hub ||
        profile.metadata.namespace !== resource.namespace ||
        profile.metadata.name !== resource.name
      ) {
        return [];
      }

      return [{ name, namespace: resource.namespace, provider: origin.entryKey }];
    });

    return headlampClusters.sort(
      (a, b) =>
        a.namespace.localeCompare(b.namespace) ||
        a.provider.localeCompare(b.provider) ||
        a.name.localeCompare(b.name)
    );
  }, [candidates, hub, items]);
}
