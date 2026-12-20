import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useMemo } from 'react';
import { isReadable } from '../common/ResourceState';
import { ClusterProfile } from '../resources';
import {
  ClusterDiscoveryOrigin,
  clusterProfileSelector,
  isClusterProfileOrigin,
  originMatchesProfile,
} from './clusterProfile';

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
      requests:
        spokeName && namespaces.size > 0
          ? [{ cluster: hub, namespaces: [...namespaces].sort() }]
          : [],
    };
  }, [configuredClusters, hub, spokeName]);

  const listOptions = {
    requests,
    labelSelector: clusterProfileSelector(spokeName),
  };
  const result = ClusterProfile.useList(listOptions);
  const { items } = result;
  const readable = isReadable(result);

  return useMemo<HeadlampClusterForSpoke[]>(() => {
    if (!spokeName || !readable) return [];
    const profilesByUid = new Map((items ?? []).map(profile => [profile.metadata.uid, profile]));
    const headlampClusters = candidates.flatMap(({ name, origin }) => {
      const { resource } = origin;
      const profile = profilesByUid.get(resource.uid);
      if (profile?.cluster !== hub || !originMatchesProfile(origin, profile)) return [];

      return [{ name, namespace: resource.namespace, provider: origin.entryKey }];
    });

    return headlampClusters.sort(
      (a, b) =>
        a.namespace.localeCompare(b.namespace) ||
        a.provider.localeCompare(b.provider) ||
        a.name.localeCompare(b.name)
    );
  }, [candidates, hub, items, readable, spokeName]);
}
