# Open Cluster Management

The Open Cluster Management (OCM) plugin helps fleet operators monitor clusters, placements, work and add-ons. When Headlamp
discovers a managed cluster from its OCM ClusterProfile, operators can go from the cluster's OCM
details page to the cluster itself in Headlamp.

The plugin requires a current Headlamp build with support for per-connection namespace requests in `KubeObject.useList`.

## Views

Headlamp includes the selected cluster in each URL. These examples use a hub connection named
`fleet-hub`, a managed cluster named `edge-west`, and a placement namespace named `fleet`.

| View | Example URL | What it shows |
| --- | --- | --- |
| Overview | `/c/fleet-hub/ocm/overview` | Fleet availability, joined clusters, Placements, work, and add-ons |
| Clusters | `/c/fleet-hub/ocm/clusters` | ManagedCluster availability, Kubernetes version, and capacity |
| ManagedCluster | `/c/fleet-hub/ocm/clusters/edge-west` | Cluster conditions, capacity, claims, and taints, with **Go to cluster** when Headlamp discovered the cluster |
| Placements | `/c/fleet-hub/ocm/placements/fleet/observability` | Placement conditions and selected clusters |
| ManifestWork | `/c/fleet-hub/ocm/manifestwork/edge-west/observability` | Target cluster, manifests, and work status |
| Add-ons | `/c/fleet-hub/ocm/addons/cluster-proxy` | Add-on install strategy and each ManagedClusterAddOn's status |
| Agent | `/c/edge-west/ocm/managed` | Klusterlet, ClusterClaims, applied work, and agent Pods on the selected managed cluster |

The OCM menu shows fleet pages for the selected hubs and **Agent** for the selected managed clusters.
Selecting both roles keeps both sets of pages available. Headlamp URLs use connection keys.
The OCM views show custom names or Headlamp display names. If several connections share a name,
the views add the resource namespace and access provider, then the management context and
connection key if needed. For example, `edge-west · fleet · read-only` and
`edge-west · fleet · admin` can reach the same API server through separate connections.

The views use Headlamp's Kubernetes resource watches. The **Status** column reports
ManagedCluster availability as seen by OCM. **Go to cluster** opens the managed cluster in Headlamp,
where you sign in to it and use Headlamp's own views. If Headlamp discovered several connections for
the cluster, such as one for each ClusterProfile namespace, the button opens a menu of them by
namespace and access provider.

## API access

| User | API and required access |
| --- | --- |
| Hub user | `get`, `list`, and `watch` on the OCM resources used by each view. ManagedCluster and ManifestWork use `v1`. Placement, PlacementDecision, and the add-on APIs use `v1beta1`. |
| Headlamp discovery and Hub user | `list` and `watch` on the Hub's `multicluster.x-k8s.io/v1alpha1` ClusterProfiles in the namespaces used for discovery. |

**Go to cluster** requires [Cluster Inventory discovery](https://github.com/kubernetes-sigs/headlamp/blob/main/docs/development/cluster-inventory.md)
and a Headlamp build that exposes [discovery origins](https://github.com/kubernetes-sigs/headlamp/blob/main/docs/development/plugins/functionality/index.md#discovered-clusters).
Headlamp needs a global OIDC client ID, issuer URL and non-empty scopes. The spoke's API server
must accept the signed-in user's OIDC token.

## License

Apache 2.0
