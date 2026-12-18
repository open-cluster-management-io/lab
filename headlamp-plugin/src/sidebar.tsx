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
/** Pages about the fleet, which only a hub has. */
const hubPages = [
  'ocm-overview',
  'ocm-clusters',
  'ocm-placements',
  'ocm-manifestwork',
  'ocm-addons',
];
/** The page about the OCM agent on a managed cluster. */
const agentPage = 'ocm-managed';

type SidebarRole = 'hub' | 'managed' | 'mixed' | 'none';

/** The role of the clusters selected when it was last detected. */
let detected: { clusters: string; role: SidebarRole } | undefined;

function selectedRole() {
  const clusters = (Utils.getClusterGroup() ?? []).join(',');
  return detected?.clusters === clusters ? detected.role : undefined;
}

/**
 * Shows the pages for the role of the selected clusters: the fleet pages on a hub, the agent
 * page on a managed cluster, and no OCM group elsewhere. Until the role is known, and when it
 * cannot be detected, every page is shown.
 */
function filterOCMPages<T extends { name: string }>(entry: T): T | null {
  switch (selectedRole()) {
    case 'hub':
      return entry.name === agentPage ? null : entry;
    case 'managed':
      return hubPages.includes(entry.name) ? null : entry;
    case 'none':
      return entry.name === ocmEntry.name ? null : entry;
    default:
      return entry;
  }
}

/** Detects the OCM role of the selected clusters and makes the sidebar apply it. */
function OCMRoleDetector() {
  const clusters = K8s.useSelectedClusters();
  const context = useOCMContext(clusters);
  const key = clusters.join(',');

  let role: SidebarRole | undefined;
  if (context.type === 'ready') {
    const hasHub = context.hub.clusters.length > 0 || context.hub.errors.length > 0;
    const hasAgent = context.managed.clusters.length > 0 || context.managed.errors.length > 0;
    role = hasHub ? (hasAgent ? 'mixed' : 'hub') : hasAgent ? 'managed' : 'none';
  }
  useEffect(() => {
    if (!role || (detected?.clusters === key && detected.role === role)) return;
    detected = { clusters: key, role };
    // Registering the group again makes the sidebar run its filters again.
    registerSidebarEntry(ocmEntry);
  }, [key, role]);

  return null;
}

export function registerOCMSidebar() {
  registerSidebarEntry(ocmEntry);
  registerSidebarEntryFilter(filterOCMPages);
  registerAppBarAction(OCMRoleDetector);
}
