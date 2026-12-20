/** Headlamp's allowed namespaces restrict a connection only when the list is not empty. */
export function namespaceAllowed(allowed: string[], namespace: string) {
  return !allowed.length || allowed.includes(namespace);
}

/** One request scope per namespace, or a single cluster-wide scope when there are none. */
export function namespaceScopes(namespaces: string[]): (string | undefined)[] {
  return namespaces.length ? namespaces : [undefined];
}
