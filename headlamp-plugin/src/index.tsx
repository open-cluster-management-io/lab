import { registerAppBarAction } from '@kinvolk/headlamp-plugin/lib';
import AddOnDetail from './addons/AddOnDetail';
import AddOnList from './addons/AddOnList';
import ClusterDetail from './clusters/ClusterDetail';
import ClusterList from './clusters/ClusterList';
import ClusterSets from './clusters/ClusterSets';
import { RecentChange } from './common/Progress';
import ManagedOverview from './managed/ManagedOverview';
import ManifestWorkDetail from './manifestwork/ManifestWorkDetail';
import ManifestWorkList from './manifestwork/ManifestWorkList';
import ManifestWorkReplicaSetDetail from './manifestworkreplicaset/ManifestWorkReplicaSetDetail';
import ManifestWorkReplicaSetList from './manifestworkreplicaset/ManifestWorkReplicaSetList';
import { registerFleetMap } from './map/FleetMap';
import { ClusterProxy } from './overview/ClusterProxy';
import { FleetConfig } from './overview/FleetConfig';
import { FleetIssues } from './overview/FleetIssues';
import { GitOps } from './overview/GitOps';
import Overview from './overview/Overview';
import { registerPage, registerPageRoute } from './pages';
import { CreateDistribution } from './placements/CreateDistribution';
import PlacementDetail from './placements/PlacementDetail';
import PlacementList, { AddOnScoreList } from './placements/PlacementList';
import { CreatePolicy } from './policies/Governance';
import { PolicyDetail, PolicyList } from './policies/Policies';
import { registerResourcePages } from './ResourcePages';
import { registerOCMSidebar } from './sidebar';

// Top-level OCM sidebar group, which shows the pages for the selected cluster's role
registerOCMSidebar();
registerFleetMap();
registerAppBarAction(RecentChange);

registerPage('ocm-overview', 'Overview', () => <Overview />, 'Fleet Overview');
registerPage('ocm-issues', 'Fleet Issues', () => <FleetIssues />);
registerPage('ocm-fleetconfig', 'FleetConfig', () => <FleetConfig />);
registerPage('ocm-cluster-proxy', 'Cluster Proxy', () => <ClusterProxy />);
registerPage('ocm-gitops', 'Argo CD', () => <GitOps />);

// Clusters
registerPage('ocm-clusters', 'Clusters', () => <ClusterList />, 'Managed Clusters');
registerPageRoute(
  'ocm-clusters',
  '/ocm/clusters/:name',
  'Managed Cluster',
  () => <ClusterDetail />,
  'ocm-cluster-detail'
);
registerPage('ocm-clustersets', 'Cluster Sets', () => <ClusterSets />);

// Placements
registerPage('ocm-placements', 'Placements', () => (
  <>
    <CreateDistribution />
    <PlacementList />
    <AddOnScoreList />
  </>
));
registerPageRoute(
  'ocm-placements',
  '/ocm/placements/:namespace/:name',
  'Placement',
  () => <PlacementDetail />,
  'ocm-placement-detail'
);
registerPage('ocm-policies', 'Policies', () => (
  <>
    <CreatePolicy />
    <PolicyList />
  </>
));
registerPageRoute(
  'ocm-policies',
  '/ocm/policies/:namespace/:name',
  'Policy',
  () => <PolicyDetail />,
  'ocm-policy-detail'
);

// ManifestWork
registerPage('ocm-manifestwork', 'ManifestWork', () => <ManifestWorkList />, 'ManifestWorks');
registerPageRoute(
  'ocm-manifestwork',
  '/ocm/manifestwork/:namespace/:name',
  'ManifestWork',
  () => <ManifestWorkDetail />,
  'ocm-manifestwork-detail'
);

// ManifestWorkReplicaSets
registerPage('ocm-manifestworkreplicasets', 'ManifestWorkReplicaSets', () => (
  <ManifestWorkReplicaSetList />
));
registerPageRoute(
  'ocm-manifestworkreplicasets',
  '/ocm/manifestworkreplicasets/:namespace/:name',
  'ManifestWorkReplicaSet',
  () => <ManifestWorkReplicaSetDetail />,
  'ocm-manifestworkreplicaset-detail'
);

// Add-ons
registerPage('ocm-addons', 'Add-ons', () => <AddOnList />);
registerPageRoute(
  'ocm-addons',
  '/ocm/addons/:name',
  'Add-on',
  () => <AddOnDetail />,
  'ocm-addon-detail'
);

registerResourcePages();

// The OCM agent on a managed cluster
registerPage('ocm-managed', 'Agent', () => <ManagedOverview />);
