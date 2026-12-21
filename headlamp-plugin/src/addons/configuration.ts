import type { ManagedClusterAddOn } from '../resources';

type Spec = Record<string, any>;

// OCM converts a v1alpha1 supported config without a default to this reserved name.
export function isConfigName(name?: string) {
  return !!name && name !== '__reserved_no_default__';
}

export function installNamespace(addon: ManagedClusterAddOn) {
  return (
    addon.jsonData.status?.namespace ||
    addon.metadata.annotations?.['addon.open-cluster-management.io/v1alpha1-install-namespace'] ||
    addon.jsonData.spec?.installNamespace
  );
}

export function validInstallStrategy(spec: Spec) {
  const strategy = spec.installStrategy;
  if (strategy === undefined) return true;
  if (
    !strategy ||
    typeof strategy !== 'object' ||
    Array.isArray(strategy) ||
    !['Manual', 'Placements'].includes(strategy.type ?? 'Manual')
  )
    return false;
  const placements = strategy.placements === undefined ? [] : strategy.placements;
  return (
    Array.isArray(placements) &&
    placements.every(
      p =>
        p &&
        typeof p.name === 'string' &&
        !!p.name &&
        typeof p.namespace === 'string' &&
        !!p.namespace &&
        (p.configs === undefined || Array.isArray(p.configs))
    )
  );
}
interface Config {
  name: string;
  namespace?: string;
  specHash?: string;
}
export interface ConfigReference {
  group: string;
  resource: string;
  desiredConfig?: Config;
  lastAppliedConfig?: Config;
  lastKnownGoodConfig?: Config;
}

export function configState({
  desiredConfig: desired,
  lastAppliedConfig: applied,
}: ConfigReference) {
  if (!desired) return 'Unknown';
  if (
    !applied ||
    desired.name !== applied.name ||
    (desired.namespace || '') !== (applied.namespace || '')
  )
    return 'Pending';
  if (!desired.specHash || !applied.specHash) return 'Unknown';
  return desired.specHash === applied.specHash ? 'Applied' : 'Pending';
}

interface InstallationStatus {
  conditions?: {
    lastTransitionTime?: string;
    type: string;
    status: string;
    reason?: string;
    message?: string;
  }[];
  configReferences?: ConfigReference[];
}

/** States of installationHealth that the Map and Fleet Issues report as errors. */
export const failedInstallationStates = [
  'Configuration failed',
  'Installation issue',
  'Retrying failed pre-delete hook',
];

export function installationHealth(status?: InstallationStatus) {
  const condition = (type: string) => status?.conditions?.find(c => c.type === type);
  const degraded = condition('Degraded');
  const available = condition('Available');
  const progress = condition('Progressing');
  const configured = condition('Configured');
  const failed = [
    'HostingClusterValidity',
    'RegistrationApplied',
    'HostingManifestApplied',
    'ManifestApplied',
    'HookManifestCompleted',
  ]
    .map(condition)
    .find(c => c?.status === 'False');
  if (failed?.type === 'HookManifestCompleted') {
    if (failed.reason === 'HookManifestIsNotCompleted')
      return { state: 'Waiting for pre-delete hook', reason: failed };
    if (failed.reason === 'HookManifestFailedRetrying')
      return { state: 'Retrying failed pre-delete hook', reason: failed };
  }
  if (failed)
    return {
      state:
        failed.reason === 'HostingClusterAutoDiscoveryPending'
          ? 'Configuration pending'
          : 'Installation issue',
      reason: failed,
    };
  if (degraded?.status === 'True') return { state: 'Degraded', reason: degraded };
  if (progress && ['Failed', 'ConfigurationUnsupported'].includes(progress.reason))
    return { state: 'Configuration failed', reason: progress };
  if (available?.status === 'False') return { state: 'Unavailable', reason: available };
  if (progress?.status === 'True' || progress?.reason === 'WaitingForCanary')
    return { state: 'Configuration pending', reason: progress };
  if (configured?.status === 'False') return { state: 'Configuration pending', reason: configured };
  if (status?.configReferences?.some(c => configState(c) === 'Pending'))
    return { state: 'Configuration pending' };
  return { state: available?.status === 'True' ? 'Available' : 'Unknown' };
}
