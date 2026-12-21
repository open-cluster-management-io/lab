import {
  K8s,
  registerAppBarAction,
  registerSidebarEntry,
  registerSidebarEntryFilter,
  Utils,
} from '@kinvolk/headlamp-plugin/lib';
import { useEffect } from 'react';
import { useOCMContext } from './helpers';

/** The OCM group in the sidebar. */
const ocmEntry = { parent: null, name: 'ocm', label: 'OCM', icon: 'vaadin:cluster' };
/**
 * The clusters each page needs, for both its sidebar entry and its routes. An `issues` page works
 * with a hub or a FleetConfig controller.
 */
export const pageRoles = {
  'ocm-overview': 'hub',
  'ocm-issues': 'issues',
  'ocm-fleetconfig': 'fleet',
  'ocm-cluster-proxy': 'hub',
  'ocm-gitops': 'hub',
  'ocm-clusters': 'hub',
  'ocm-clustersets': 'hub',
  'ocm-placements': 'hub',
  'ocm-policies': 'hub',
  'ocm-manifestwork': 'hub',
  'ocm-manifestworkreplicasets': 'hub',
  'ocm-addons': 'hub',
  'ocm-hub': 'hub',
  'ocm-access': 'hub',
  'ocm-addontemplates': 'hub',
  'ocm-addondeploymentconfigs': 'hub',
  'ocm-policysets': 'hub',
  'ocm-placementbindings': 'hub',
  /** The page about the OCM agent on a managed cluster. */
  'ocm-managed': 'managed',
} as const;
export type OCMPageName = keyof typeof pageRoles;
const roleByName = new Map(Object.entries(pageRoles));

type Roles = { hub: boolean; managed: boolean; fleet: boolean };
let detected: { clusters: string; roles: Roles } | undefined;

function filterOCMPages<T extends { name: string }>(entry: T): T | null {
  const clusters = (Utils.getClusterGroup() ?? []).join(',');
  if (detected?.clusters !== clusters) return entry;
  const { hub, managed, fleet } = detected.roles;
  if (entry.name === ocmEntry.name) return hub || managed || fleet ? entry : null;
  const role = roleByName.get(entry.name);
  const offered = { hub, managed, fleet, issues: hub || fleet };
  return !role || offered[role] ? entry : null;
}

function OCMRoleDetector() {
  const clusters = K8s.useSelectedClusters();
  const context = useOCMContext(clusters);
  const key = clusters.join(',');
  const available = (role: { clusters: string[]; errors: unknown[] }) =>
    !!(role.clusters.length || role.errors.length);
  const roles =
    context.type === 'ready'
      ? {
          hub: available(context.hub),
          managed: available(context.managed),
          fleet: available(context.fleet),
        }
      : undefined;
  useEffect(() => {
    if (
      !roles ||
      (detected?.clusters === key &&
        detected.roles.hub === roles.hub &&
        detected.roles.managed === roles.managed &&
        detected.roles.fleet === roles.fleet)
    )
      return;
    detected = { clusters: key, roles };
    // Registering the group again makes the sidebar run its filters again.
    registerSidebarEntry(ocmEntry);
  }, [key, roles]);

  return null;
}

export function registerOCMSidebar() {
  registerSidebarEntry(ocmEntry);
  registerSidebarEntryFilter(filterOCMPages);
  registerAppBarAction(OCMRoleDetector);
}
