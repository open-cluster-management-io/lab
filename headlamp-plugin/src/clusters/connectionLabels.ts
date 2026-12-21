import { K8s } from '@kinvolk/headlamp-plugin/lib';
import { useMemo } from 'react';

/** Keep Headlamp connection keys for navigation even when several connections share a name. */
function createConnectionLabels(config: ReturnType<typeof K8s.useClustersConf>) {
  const displayedProviders = new Map<string, string>();
  const entries = Object.values(config ?? {}).map(({ name, meta_data }) => {
    const presentation = meta_data?.presentation;
    const fields = presentation?.fields;
    return {
      name,
      label: meta_data?.extensions?.headlamp_info?.customName || presentation?.displayName || name,
      summary: [fields?.namespace, fields?.provider].filter(Boolean).join(' · '),
      provider: fields?.provider,
      root: fields?.root,
    };
  });
  const labels = new Map(entries.map(({ name, label }) => [name, label]));

  // Add context only to labels that are still ambiguous at each step.
  for (const field of ['summary', 'root', 'name'] as const) {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const label of labels.values()) {
      if (seen.has(label)) duplicates.add(label);
      seen.add(label);
    }
    if (!duplicates.size) break;
    for (const entry of entries) {
      const label = labels.get(entry.name);
      if (!duplicates.has(label) || !entry[field]) continue;
      labels.set(entry.name, label + ' · ' + entry[field]);
      if (field === 'summary' && entry.provider) displayedProviders.set(entry.name, entry.provider);
    }
  }
  return (name: string, provider?: string) => {
    const label = labels.get(name) ?? name;
    return provider && displayedProviders.get(name) !== provider ? label + ' · ' + provider : label;
  };
}

export function useConnectionLabels() {
  const config = K8s.useClustersConf();
  const label = useMemo(() => createConnectionLabels(config), [config]);
  return { config, label };
}
