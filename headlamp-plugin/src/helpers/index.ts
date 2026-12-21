import { ApiProxy } from '@kinvolk/headlamp-plugin/lib';
import { createContext, useContext, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import type { ResourceError } from '../common/ResourceState';

export type OCMRole = 'hub' | 'managed' | 'fleet';
type RoleDiscovery = { clusters: string[]; errors: { cluster: string; error: ResourceError }[] };
interface ManagedAPIs {
  agents?: string[];
  applied?: string[];
  claims?: string[];
  properties?: string[];
}
type OCMContext =
  | { type: 'loading' }
  | {
      type: 'ready';
      hub: RoleDiscovery;
      fleet: RoleDiscovery;
      managed: RoleDiscovery & ManagedAPIs;
    };

export interface PageConnections extends ManagedAPIs {
  fleetClusters?: string[];
  clusters?: string[];
  label: (name: string) => string;
  clusterColumn:
    | 'cluster'
    | {
        id: string;
        label: string;
        getValue: (row: { cluster: string }) => string;
      };
}

export const OCMPageConnections = createContext<PageConnections>({
  label: name => name,
  clusterColumn: 'cluster',
});

export function useOCMPageConnections() {
  return useContext(OCMPageConnections);
}

/** Connections serving the current page's API. Outside an OCM page the SDK uses the selected connections. */
export function useOCMPageClusters() {
  return useOCMPageConnections().clusters;
}

export async function hasResource(cluster: string, apiVersion: string, resource: string) {
  try {
    // Absent API groups can return a plain-text 404 from the Kubernetes API server.
    const response: Response = await ApiProxy.clusterRequest(`/apis/${apiVersion}`, {
      cluster,
      autoLogoutOnAuthError: false,
      isJSON: false,
    });
    const discovery: { resources: { name: string }[] } = await response.json();
    return discovery.resources.some(item => item.name === resource);
  } catch (error) {
    if ((error as ResourceError).status === 404) return false;
    throw error;
  }
}

async function discoverRole(
  clusters: string[],
  version: string,
  resource: string
): Promise<RoleDiscovery> {
  const results = await Promise.allSettled(
    clusters.map(cluster => hasResource(cluster, version, resource))
  );
  const role: RoleDiscovery = { clusters: [], errors: [] };
  results.forEach((result, i) => {
    if (result.status === 'rejected')
      role.errors.push({ cluster: clusters[i], error: result.reason });
    else if (result.value) role.clusters.push(clusters[i]);
  });
  return role;
}

// A route and the sidebar may discover the same selection on the same render.
const inFlight = new Map<string, Promise<OCMContext>>();
function discoverOCM(clusterKey: string, navigation: string): Promise<OCMContext> {
  const requestKey = JSON.stringify([clusterKey, navigation]);
  const current = inFlight.get(requestKey);
  if (current) return current;
  const clusters: string[] = JSON.parse(clusterKey);
  const request = Promise.all([
    discoverRole(clusters, 'cluster.open-cluster-management.io/v1', 'managedclusters'),
    discoverRole(clusters, 'operator.open-cluster-management.io/v1', 'klusterlets'),
    discoverRole(clusters, 'work.open-cluster-management.io/v1', 'appliedmanifestworks'),
    discoverRole(clusters, 'cluster.open-cluster-management.io/v1alpha1', 'clusterclaims'),
    discoverRole(clusters, 'about.k8s.io/v1alpha1', 'clusterproperties'),
    discoverRole(clusters, 'fleetconfig.open-cluster-management.io/v1beta1', 'hubs'),
  ])
    .then(([hub, agents, applied, claims, properties, fleet]): OCMContext => {
      const managed = clusters.filter(
        c => agents.clusters.includes(c) || applied.clusters.includes(c)
      );
      const errors = new Map(
        [
          ...agents.errors,
          ...applied.errors,
          ...properties.errors.filter(e => managed.includes(e.cluster)),
          ...claims.errors.filter(e => managed.includes(e.cluster)),
        ].map(e => [e.cluster, e])
      );
      return {
        type: 'ready',
        hub,
        fleet,
        managed: {
          clusters: managed,
          errors: [...errors.values()],
          agents: agents.clusters,
          applied: applied.clusters,
          properties: properties.clusters.filter(c => managed.includes(c)),
          claims: claims.clusters.filter(c => managed.includes(c)),
        },
      };
    })
    .finally(() => inFlight.delete(requestKey));
  inFlight.set(requestKey, request);
  return request;
}

/** Detects the OCM role of the selected clusters and retries on navigation if no role was found. */
export function useOCMContext(clusters: string[]): OCMContext {
  const location = useLocation();
  const navigation = location.key ?? location.pathname;
  const clusterKey = JSON.stringify(clusters);
  const [result, setResult] = useState<{
    clusterKey: string;
    navigation: string;
    context: OCMContext;
  }>();
  const context: OCMContext =
    result?.clusterKey === clusterKey ? result.context : { type: 'loading' };
  const retry =
    context.type === 'ready' &&
    (context.hub.errors.length > 0 ||
      context.managed.errors.length > 0 ||
      context.fleet.errors.length > 0 ||
      (!context.fleet.clusters.length &&
        !context.hub.clusters.length &&
        !context.managed.clusters.length));
  const shouldDiscover = context.type === 'loading' || (retry && result.navigation !== navigation);

  useEffect(() => {
    if (!shouldDiscover) return;
    let current = true;
    void discoverOCM(clusterKey, navigation).then(context => {
      if (current) setResult({ clusterKey, navigation, context });
    });
    return () => {
      current = false;
    };
  }, [clusterKey, navigation, shouldDiscover]);

  return context;
}

export function getConditionStatus(
  conditions:
    | Array<{
        type: string;
        status: string;
        message?: string;
        reason?: string;
        lastTransitionTime?: string;
      }>
    | undefined,
  conditionType: string
): { status: string; message: string; reason: string; lastTransitionTime?: string } | null {
  if (!conditions) return null;
  const condition = conditions.find(c => c.type === conditionType);
  if (!condition) return null;
  return {
    status: condition.status,
    lastTransitionTime: condition.lastTransitionTime,
    message: condition.message ?? '',
    reason: condition.reason ?? '',
  };
}
