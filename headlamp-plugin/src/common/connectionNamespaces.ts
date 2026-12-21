import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { namespaceAllowed } from './namespaces';

// Headlamp's public getter returns [] both for unrestricted connections and for a
// configured selector with no matches. Only the former permits a cluster-wide list.
export function connectionNamespaces(cluster: string) {
  const allowed = K8s.cluster.getAllowedNamespaces(cluster);
  if (allowed.length) return allowed;
  try {
    const settings = JSON.parse(localStorage.getItem('cluster_settings.' + cluster) ?? '{}');
    if (settings?.allowedNamespacesSelector?.trim()) return undefined;
  } catch {
    // Follow Headlamp's fallback for missing or malformed settings.
  }
  return allowed;
}

export function connectionAllowsNamespace(cluster: string, namespace: string) {
  const allowed = connectionNamespaces(cluster);
  return !!allowed && namespaceAllowed(allowed, namespace);
}
