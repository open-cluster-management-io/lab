# Open Cluster Management

The Open Cluster Management (OCM) plugin helps fleet operators review registrations, inspect
placement decisions and policy violations, distribute manifests, and monitor work and add-ons. When Headlamp
discovers a managed cluster from its OCM ClusterProfile, operators can go from the cluster's OCM
details page to the cluster itself in Headlamp.

## Headlamp compatibility and installation

Use [Headlamp v0.47.0](https://github.com/kubernetes-sigs/headlamp/releases/tag/v0.47.0)
or later. This release exposes the ClusterProfile behind a discovered connection to plugins.
The Map uses Headlamp's map sources and kind icons. Fleet Issues and cluster navigation
request the relevant namespaces separately for each connection.

The [OCM Headlamp solution](https://github.com/open-cluster-management-io/ocm/tree/main/solutions/headlamp)
can load the plugin from a container image. Run this command in `lab/headlamp-plugin`
to build the image used by the kind demo.

```sh
docker build -f build/Dockerfile.base -t local/headlamp-ocm:dev .
```

For an existing hub, set `HEADLAMP_OCM_PLUGIN_IMAGE` to
an image the hub can pull. The image copies `headlamp-ocm/` into the shared
`/headlamp-plugins` volume, including the plugin metadata and English and Japanese catalogs.

## Views

Headlamp includes the selected cluster in each URL. These examples use a hub connection named
`fleet-hub`, a managed cluster named `edge-west`, and a placement namespace named `fleet`.

| View | Example URL | What it shows |
| --- | --- | --- |
| Map | `/c/fleet-hub+edge-west/map` | Placement decisions and ClusterProfiles on the hub, work distribution, and related objects on the selected clusters |
| Overview | `/c/fleet-hub/ocm/overview` | Fleet availability, joined clusters, Placements, work, and add-ons |
| Fleet Issues | `/c/fleet-hub/ocm/issues` | Registration, clock drift, binding and scheduling problems, expired scores, delivery and feedback failures, GitOps, policy and add-on issues, failed grants, overdue token refreshes and expiring accounts |
| FleetConfig | `/c/controller/ocm/fleetconfig` | Hub and Spoke phases, missing Hub references, add-on differences, configuration hashes and upgrade conditions |
| Argo CD | `/c/fleet-hub/ocm/gitops` | GitOpsCluster placements, ApplicationSet generators, standalone pull Applications, spoke feedback and aggregate reports |
| Cluster Proxy | `/c/fleet-hub/ocm/cluster-proxy` | Proxy server deployment, service endpoints, certificate signing and agent health by cluster |
| Hub & Profiles | `/c/fleet-hub/ocm/hub` | ClusterManager registration and Work drivers, auto-approval rules, import renderers, running images, rollout generations, feature gates and ClusterProfile connections |
| Access | `/c/fleet-hub/ocm/access` | ManagedServiceAccount rotation, token expiry and account lifetime, plus ClusterPermission roles, subjects and reported grants |
| Clusters | `/c/fleet-hub/ocm/clusters` | ManagedCluster availability, Kubernetes version, and capacity |
| Cluster Sets | `/c/fleet-hub/ocm/clustersets` | Cluster set members, managed namespaces on spokes and the binding status in hub namespaces |
| ManagedCluster | `/c/fleet-hub/ocm/clusters/edge-west` | Heartbeat, fleet assignments, issues, cluster sets, agent health, capacity, claims, taints and access reports |
| Placements | `/c/fleet-hub/ocm/placements/fleet/observability` | Eligibility checks, tolerations, prioritizer weights, current add-on scores and decision groups |
| Policies | `/c/fleet-hub/ocm/policies/fleet/require-labels` | Distribution paths, dependencies, compliance by cluster, template violations and PolicyAutomation jobs |
| Policy Sets | `/c/fleet-hub/ocm/policysets` | Policies, exclusions, remaining distribution paths and estimated target changes |
| Placement Bindings | `/c/fleet-hub/ocm/placementbindings` | Placement references, subjects, restricted bindings and enforcement overrides |
| Add-on Templates | `/c/fleet-hub/ocm/addontemplates` | Agent manifests, registration settings and add-ons referencing the template |
| Add-on Configs | `/c/fleet-hub/ocm/addondeploymentconfigs` | Node placement, proxies, registry mirrors, resource requirements and affected installations |
| AppliedManifestWork | `/c/edge-west/ocm/appliedmanifestworks/agent-observability` | Reported resources, eviction timing, workload owners and the originating hub work |
| ManifestWork | `/c/fleet-hub/ocm/manifestwork/edge-west/observability` | Target cluster, manifest YAML, applied and available conditions, failure reasons and feedback for each resource |
| ManifestWorkReplicaSet | `/c/fleet-hub/ocm/manifestworkreplicasets/fleet/observability` | Canary groups, rollout limits and per-cluster progress, the template and generated work |
| Add-ons | `/c/fleet-hub/ocm/addons/cluster-proxy` | Dependencies, install strategy, configuration hashes and status by cluster |
| Agent | `/c/edge-west/ocm/managed` | Klusterlet, ClusterClaims, ClusterProperties, applied work, and agent Pods on the selected managed cluster |

The OCM menu shows fleet pages for the selected hubs and **Agent** for the selected managed clusters.
Selecting both roles keeps both sets of pages available. **FleetConfig** and **Fleet Issues**
are available on controller connections that serve FleetConfig Hubs. Spokes inherit the
bundle target from the referenced Hub on the same connection. Both views compare requested
Hub add-ons with reported names, namespaces and bundle versions, and Spoke add-ons with
reported enabled names. A Hub reference outside the visible namespaces remains unknown.
Fleet Issues also reports an unhealthy Hub or Spoke when individual conditions still match.

**Overview** groups Kubernetes versions and CPU and memory totals by hub and cluster set.
Expand a version to see the members. A hub total counts each cluster once, even when it belongs
to several sets. Missing reports are counted separately. Allocatable includes resources already
requested by workloads.

**Fleet Issues** supports multiple selections for connection, managed cluster, severity and kind.
For example, `/c/fleet-hub/ocm/issues?ocmIssueKind=ManifestWork&ocmIssueSeverity=error`
shows delivery errors. The URL keeps the selections and sort order. Free text stays in the page.
CSV export includes identifiers, status and timestamps for the matching rows. The coverage table
shows which APIs were readable on each connection. Elapsed time is unknown when the matching
transition has no timestamp.

**Fleet Issues** distinguishes new join requests from hub denials and flags clock drift even
when the cluster is available. A Placement binding counts only if its set exists on that hub.
A Work can be available while a resource fails to report feedback. The issue identifies that
resource. A pending Policy lists observed dependency mismatches, excluding templates with
`ignorePending`. If a pending transition has a timestamp, the page allows ten minutes for the
initial report before listing an unexplained wait. Failed AnsibleJobs remain visible while the
owning automation and job are retained. A later successful job for the same targets is identified
separately.

**Argo CD** checks the generator ConfigMap before matching PlacementDecisions in the
ApplicationSet namespace. For Clusters and List generators the page shows Applications
owned by a set in a GitOpsCluster's Argo CD namespace or linked to OCM pull delivery.
Push deployments use the hub Application status. Pull deployments use the Application
feedback in the annotated ManifestWork, including the revision and operation phase.
**Waiting for Work update** means the Application inside the Work has yet to match the
hub's desired spec. The comparison accounts for the controller's in-cluster destination
rewrite and preserves the destination namespace.
For example, a pull Application named `billing` with a UID starting with `07abc` targeting
`edge-west` uses Work `edge-west/billing-07abc`. The feedback must identify the Application
in its destination namespace. Fleet Issues flags OutOfSync, Degraded, Missing and failed
operations. A missing target annotation, an unregistered target and a missing matching Work
are shown separately. A cluster labeled `local-cluster=true` skips pull propagation.
When the Work cannot be checked directly, an aggregate can supply an issue if its Application
and Work path both match.
Missing or stale feedback leaves the result unknown. The MulticlusterApplicationSetReport
appears separately so operators can compare the aggregate with each delivery.

**Cluster Proxy** shows the conditions reported by each ManagedProxyConfiguration.
The agent list comes from `cluster-proxy` ManagedClusterAddOns on the same hub.
The proxy services show the cluster IP and any reported load balancer ingress.

Headlamp URLs use connection keys.
The OCM views show custom names or Headlamp display names. If several connections share a name,
the views add the resource namespace and access provider, then the management context and
connection key if needed. For example, `edge-west · fleet · read-only` and
`edge-west · fleet · admin` can reach the same API server through separate connections.

A ManifestWorkReplicaSet finds its ManifestWorks by the
`work.open-cluster-management.io/manifestworkreplicaset-owner` annotation, including long names.
Works from older controllers are matched by the legacy `work.open-cluster-management.io/manifestworkreplicaset` label.

If a Headlamp watch stops after a successful list, a warning identifies the affected
connection. Cached rows can remain visible. Impact estimates that need that list wait
for live updates to resume.

The **Status** column reports
ManagedCluster availability as seen by OCM. **Go to cluster** opens the managed cluster in Headlamp,
where you sign in to it and use Headlamp's own views. If Headlamp discovered several connections for
the cluster, such as one for each ClusterProfile namespace, the button opens a menu of them by
namespace and access provider.

## Cluster operations

For a deleting cluster, **Cluster operations** shows the elapsed time, deletion condition,
finalizers and the remaining resources. The default `ResourceCleanup` order is ManagedClusterAddOns
followed by ManifestWorks. The registration controller can override that order. Within each kind, the
controller processes lower `open-cluster-management.io/cleanup-priority` values first.
Missing or invalid values have priority zero. Other resource kinds may also delay deletion.

On a ManagedCluster such as `edge-west`, expand a count to open the corresponding Placements,
ManifestWorks, add-ons or Policies on that hub. **Needs attention** links to individual reports.
The dashboard reads work, add-ons and replicated policies in `edge-west` and finds the cluster
in visible PlacementDecisions across namespaces. Counts include only complete reports. While a
Placement is missing a decision shard, the dashboard shows its name alongside the confirmed count.
Totals reflect the namespaces the connection can see.
If a connection excludes the cluster namespace, the dashboard marks its reports as unavailable.

The last heartbeat comes from the `managed-cluster-lease` Lease. **Certificate requests and renewals**
shows retained cluster CSRs and the expiration of issued certificates. The agent may have switched
certificates since issuance. Expand **Agent conditions** to read Klusterlet conditions over one
discovered connection. **Agent** opens that connection for Pod and Klusterlet details.
**Service accounts and permissions** shows ManagedServiceAccount rotation and expiration data and
the subjects, roles, rules and per-resource conditions reported by ClusterPermission. Neither report
needs the contents of a Secret.

A cluster set can manage namespaces on its members. For example, if the set requests
`payments`, its detail shows which members report that namespace in
`status.managedNamespaces`. This report describes the hub’s assignment. The namespace may
still be reconciling on the spoke. A binding in `fleet` lets a Placement use the set on the hub.

For Hosted and SingletonHosted agents, open **Agent** on the hosting connection to check Pods,
feature gates and claim limits. The managed connection can show applied works independently.
When the agent reports a hosting cluster, the hub links to it from the member's claims.
**Compare with spoke claims** compares each verified connection with the hub report separately.
When the Klusterlet is identifiable, it also shows which Placement predicates and decision group
selectors would change after synchronization. A hosted agent requires a unique connection to the
reported hosting cluster. With both sources enabled, a ClusterProperty takes precedence over a
ClusterClaim of the same name. The agent ignores entries labeled `open-cluster-management.io/spoke-only`
and limits non-reserved claims in name order. When the Klusterlet specifies a zero limit,
the operator omits the flag and the agent uses its default of 20.

**Agent** shows the Klusterlet's registration method and the configured bootstrap order.
With `MultipleHubs` enabled, the agent can retry registration after the hub connection times out
or the hub revokes acceptance. The list shows Secret names in priority order. It does not read
Secret contents or identify the active hub from that order.
**Agent configuration and images** shows external API origins, health and metrics ports,
the status synchronization interval and eviction grace period. **Running agents** follows
Deployment and ReplicaSet owners on the agent connection. It compares the Klusterlet image
with the Pod specification and shows the image and readiness reported by the container runtime.

With EphemeralIdentity enabled, a ManagedServiceAccount becomes eligible for deletion at
its creation time plus `spec.ttlSecondsAfterCreation`. Rotating the token does not extend this
lifetime. The account view checks the hub manager Deployment and the agent configuration
in the available ManifestWork. Either controller can enable deletion. The manager skips this
controller in `AddOnTemplate` mode. Missing or ambiguous evidence leaves the corresponding
state unknown. A deadline alone does not confirm that deletion will occur.

Fleet Issues flags inactive TTL settings when both controllers are disabled. It also reports
accounts within seven days of their deadline, expired tokens and `TokenReported=False`.
The account view compares requested and issued validity. An agent
refreshes tokens automatically, even with the deprecated `rotation.enabled` set to false.
For a ten-hour token issued at 08:00, the expected refresh is 16:00. Fleet Issues flags an
overdue refresh after the agent's five-second delay. When the last refresh time is unknown,
the warning uses the seven days before token expiry.

**Executor permissions** on a ManifestWork lists ClusterPermission bindings that refer to
its ServiceAccount or one of its groups in the target cluster. A ManagedServiceAccount subject
matches the executor in the `managed-serviceaccount` add-on's installation namespace.
When both binding fields are present, a nonempty `clusterRoleBindings` list takes precedence
over `clusterRoleBinding`. A ServiceAccount subject without a namespace in a RoleBinding
uses the binding's namespace. The creation form pairs a pod reader Role with a RoleBinding
and leaves the ServiceAccount name for the author to fill in.

**RBAC delivery** links a ClusterPermission to the ManifestWork owned by its UID on the same
hub and in the same namespace. The Work links back to its owner. The ClusterPermission page
also shows matching accounts and Work executors. If validation or Work generation fails, or
the Work awaits its first apply result, earlier resource errors are hidden. Fleet Issues
identifies current role and binding failures. An intended grant can differ from effective access.

**Compare live resources** on a ManifestWork lists changed field paths on a verified spoke.
For example, a changed Deployment image appears as `/spec/template/spec/containers/0/image`.
The comparison requires a matching applied resource UID or owner. It skips Secrets, read-only
manifests and fields added by the API server. CreateOnly differences are informational.
Equivalent container quantities, such as `1` and `1000m` CPU, compare equal. It checks the relative order
of declared init containers and environment variables even when a webhook inserts entries.
It honors JSON pointers and simple JSON paths in server-side apply ignore rules. `OnSpokePresent` fields are excluded.
`OnSpokeChange` differences are shown separately because a hub edit can update these fields.
A named container filter can identify the same container after sidecar injection. The view
lists fields excluded by unsupported paths. An expression with no identifiable scope leaves
the resource unverified.

**AppliedManifestWork** estimates the eviction deadline from the reported start time and the
matching Klusterlet's grace period. For a hosted agent the hosting connection must be selected.
An endpoint hash mismatch can also result from using different URLs for the same hub.

## Placement and policy reports

The Placements page lists all reported scores in the selected namespaces, including scores
that no Placement currently uses. Each Placement detail shows the weights and reports it uses.

With the OCM scheduler, an `Additive` Placement starts with `Balance` and `Steady` at weight 1.
An explicit configuration replaces the corresponding weight. `Exact` uses only the configured
prioritizers. An omitted weight defaults to 1, including in draft simulations. An explicit
zero disables a prioritizer. For a score named `price` from
`edge-west/cost`, a value of 4 at weight -2 contributes -8. An expired report or a missing
score contributes zero. These inputs can change after scheduling. The selected cluster table
shows the score from the decision when the scheduler reports one.

With `PlacementDecisionScoreStatus` enabled, the detail page shows when a score-only change
can next be recorded. For example, a last update at 10:00 and a `scoreRateLimit` of `5m`
allow another update at 10:05. Changes to the selected clusters can be recorded immediately.

**Why was a cluster selected or skipped?** compares the current cluster sets and namespace
bindings with each cluster's labels, claims and taints. A matching predicate can still depend on
CEL and ranking. The scheduler's recorded decisions identify the actual targets.

With `PlacementDebugServer` enabled on a visible local ClusterManager, **Simulate current
Placement** requests the scheduler's filter stages, weighted scores and expected targets.
**Simulate proposed Placement** evaluates a creation or edit without saving it. For example,
a draft with `numberOfClusters: 1` predicts the top-ranked cluster. The first filter compares
the returned clusters with the eligible clusters visible to the user. Later filters compare
successive scheduler results. After a successful simulation the impact review uses the predicted
targets, including changes due to CEL and ranking. A new run clears that prediction. The simulation
is a snapshot and can differ from a later decision.

The Kubernetes API server normally removes the caller's Authorization header. If the
service proxy cannot authenticate to the debugger, **Import a debugger response** accepts
the JSON returned by an authorized request to the debugger, for example
`GET /debug/placements/fleet/observability`. Drafts use `POST /debug/placements/` with the
displayed Placement. The browser checks the namespace, name, spec, filter results and weighted
totals. It orders clusters by decreasing score and then by name. The response does not identify
which hub produced it. A result that includes a member outside the visible eligible set cannot
establish a removal. Changes to selection inputs invalidate the prediction and its impact report.

**Decision group preview** assigns each cluster to the first matching label and claim rule.
For example, `clustersPerDecisionGroup: 25%` splits five selected clusters into groups of at
most two. The preview orders each group by name or by reported score. Ties use cluster names.
The remaining clusters form separate groups.

**SIG Multicluster decision sync** compares an OCM PlacementDecision with its namesake in
`multicluster.x-k8s.io/v1alpha2` in the same namespace. It checks the scheduler, owner,
labels, selected clusters, reasons and ClusterProfile references. This API is optional.
If the local ClusterManager disables SIGPlacementDecision, the page explains why no copies
are expected. The page hides ReplicaSet creation when the local ClusterManager explicitly
disables ManifestWorkReplicaSet. If the gate is omitted, the controller default depends
on the OCM version and the creation form asks you to check it.

**Policies** uses the optional OCM governance APIs. The hub policy provides the per-cluster
summary. Template reports come from copies with the corresponding
`policy.open-cluster-management.io/root-policy` label, for example `fleet.require-labels`.
Readers need access to the managed cluster namespaces to see their detailed violations.
For OperatorPolicy templates, **Related resources** shows the subscription, upgrade approval,
removal behavior and the reported OLM resources, including InstallPlans and ClusterServiceVersions.

**Policy dependencies** compares required and reported compliance for each cluster and
template. A PolicySet dependency expands into its member policies. With `ignorePending`,
a template can report Compliant while still waiting for a dependency. **PolicyAutomation**
shows the trigger mode, cluster events, and retained AnsibleJobs owned by that automation.
The source Policy page supports creating and editing automations. **Request manual rerun**
adds the rerun annotation after confirmation. The controller selects targets when it runs and
can launch a job even when no violations are reported.

A policy review compares the effective remediation action per cluster after binding overrides.
For example, a restricted binding can change `inform` to `enforce` on `edge-west` while
the distribution list stays the same. A disabled policy has no effective targets.

A Placement review compares cluster set membership, selectors, claims and taints before and
after a change. It shows the affected ManifestWorkReplicaSets, policies, add-ons and generated
works on clusters that fail the proposed checks. When another Placement keeps the cluster
selected, the preview shows changes to enforcement or effective add-on configuration
after cluster-specific overrides. Candidate counts can differ from the final
decision when ranking, CEL expressions or a cluster limit apply. The review flags disabled
scheduling and spread constraints that the built-in scheduler ignores.

Editing a cluster's labels or taints, its set membership, a set selector or a binding also
shows both additions and withdrawals. For example, if changing `team: blue` to `team: green`
moves a cluster between two unlimited Placements distributing the same policy, the review
shows any change to enforcement while retaining the policy. A new candidate subject to
ranking or CEL can leave the outcome unknown. Previews check reported decision names and
counts against the Placement and withhold estimates for missing or overlapping results
and conflicting decision group labels.

**Related GitOps deployments** shows GitOpsCluster references and ApplicationSets whose
generator ConfigMap identifies OCM PlacementDecisions. Matches use current decisions in
the ApplicationSet namespace. Applications and pull-mode Works use their current ownership
and delivery metadata. Other generators and sync policies can preserve these applications.

The review identifies each generated Work by its replica set, placement and target cluster.
For each manifest it checks the deletion policy and other visible Works that manage the same
object. The actual outcome depends on the live owners on the spoke. When decisions are
unavailable, the review withholds target counts that depend on them.

An add-on review compares installed clusters with the proposed Placements. The last matching
Placement supplies the configuration, with cluster-specific overrides taking priority.
If the change would remove every visible installation or the removal targets are unknown,
the editor asks you to confirm that you intend the change. Review the cluster names again
if the list changes before you save.
Switching to Manual keeps existing installations. An uninstall review shows the dependent
add-ons on each affected cluster, including indirect dependencies. The lifecycle view shows
registration, hosting, manifest application, pre-delete hooks and outstanding finalizers.
For Lease health checks it reads the add-on's heartbeat through each verified connection to the
spoke or hosting cluster. A heartbeat older than five minutes is marked expired. Customized
checks rely on the add-on manager's report.
**Hosting diagnostics** compares the resolved host with the managed cluster's claim.
Auto-discovery requires a shared ManagedClusterSet other than `default` or `global`.
A resolved host remains in effect if the claim changes. On a shared host, the source
add-on namespace distinguishes Works from different managed clusters.

For example, if a PolicySet excludes `edge-west` but a second PlacementBinding still places
the same policy there, **Still distributed by** identifies that binding. A `restricted` binding
can override enforcement only on clusters already selected through another path. The estimates
use visible PlacementDecisions. The policy's status shows the controller's actual reports.

## Hub actions

The detail page shows the hub connection and target before a write. The plugin uses the
signed-in user's Kubernetes permissions on that connection.

| Action | Effect |
| --- | --- |
| Review Registration | **Approve Selected CSR** approves one pending bootstrap request, including requests to rejoin. For the OCM gRPC signer the dialog shows the original requester recorded by the gRPC server. **Accept on Hub** independently sets `spec.hubAcceptsClient` to true. Neither action alone indicates that the cluster has joined. |
| Create ManifestWork | A ManagedCluster such as `edge-west` is the target namespace on the hub. The input accepts separate manifests or a single spec with `workload.manifests`. A spec can include `executor`, `deleteOption` and per-resource `manifestConfigs` such as ReadOnly, feedback and completion rules from the first delivery. |
| Create Placement | On **Placements**, choose the hub and namespace and review the selection criteria. |
| Create ManifestWorkReplicaSet | On a Placement, specify the manifest template and rollout strategy. For example, the `fleet/observability` Placement can distribute a DaemonSet to its selected clusters. The review shows currently visible decisions. Later decisions can change the targets. |
| Change cluster set | On a ManagedCluster, change its exclusive cluster set label. Selector-based memberships still follow labels. |
| Bind namespace / Unbind | On **Cluster Sets**, create or remove a ManagedClusterSetBinding. This may change the targets of existing Placements. |
| Install add-on / Uninstall | The cluster dashboard offers manual add-ons with their defaults. The add-on detail allows editing configuration references and uninstalling a manual installation. Placement-managed installations follow their source. |
| Edit labels and taints / Revoke acceptance | Change scheduling inputs or set `spec.hubAcceptsClient` to false. The cluster record remains available for re-registration. Exclusive set membership has a separate action. |
| Create or edit | Author a ManagedClusterSet, Policy, PolicySet, PlacementBinding, ManagedServiceAccount or ClusterPermission. The starting Policy is disabled and uses `inform`. A source Policy can switch between `inform` and `enforce`. |
| Add-on configuration | Create an AddOnTemplate or AddOnDeploymentConfig, or start with a copy of an existing spec. The new object receives its own identity and status. |
| Edit Spec | Edit a Placement, source Policy, standalone ManifestWork, ManifestWorkReplicaSet, add-on definition, template or deployment config. Changes to generated works and replicated policies go through their source. |
| Delete | Standalone works, user-managed ManifestWorkReplicaSets and user-managed cluster sets require a name confirmation. The request checks the reviewed UID and resource version. The `default` and `global` sets are protected. |

**Server-side dry run** sends the proposed request to the hub with `dryRun=All`. Create and
update requests use `fieldValidation=Strict` for both dry run and save. The review shows
server changes to the spec, binding fields, labels and annotations, including changes
outside the edited fields. Saving requires separate confirmation and can still
fail if permissions or the resource change. The dry run does not validate admission on spokes.

An editor keeps the original spec and draft if another writer changes the spec. A new review
compares the draft to the latest version, provided the object still has the same UID.

**Latest OCM change** reopens the latest saved resource for each selected hub until the page reloads.
The plugin keeps only its reference and generation in memory. A replica set shows rollout progress
by cluster. For a deleted replica set, the view tracks the remaining visible works and finalizers.
Foreground deletion waits for generated works. With Background, the parent can disappear first.
Each Work's deletion policy controls how its managed resources are handled. Policy compliance reports can predate a change until controllers report again.

Review shows YAML differences and identifies manifests added or removed by name. Removing a
manifest or changing selection can remove live resources. Work settings show the executor,
update strategies and deletion policy. Work status is pending until the agent observes the
current generation. A completed work is terminal. For a standalone work with a TTL, its
completion timestamp determines the TTL deadline. Automatic cleanup requires
`CleanUpCompletedManifestWork` on the hub. The view reports an unknown setting if the local
ClusterManager is unavailable. Actual deletion may happen later. Add-on configuration reports compare the desired, last applied and last known
good revisions, including changes in spec hash for a configuration with the same name.

The rollout view uses the oldest live Work for each Placement and cluster. If a referenced
Placement disappears, its retained Work can prevent another Placement from deploying to the
same cluster. A skipped target leaves the concurrency slot available for the next cluster.
The view estimates deadlines and minimum success times from current agent conditions. A missing or invalid
decision group index suspends the queue estimate for that Placement. Mandatory groups tolerate
no failures. The remaining failure budget applies across the Placement for Progressive and
separately to each group for ProgressivePerGroup. Exceeding the group limit blocks the
next group. Unstarted members of the current group can still receive work.
Progressive counts mandatory groups in the failure percentage and excludes them from
the concurrency calculation. Next candidates are
estimates based on visible work and available slots. A restricted connection may hide active work.

**Trace to spoke** lists matching AppliedManifestWorks for each verified connection.
The delivery timeline orders timestamps from the current PlacementDecision, Work,
AppliedManifestWork and selected workload, including reported container starts and stops.
A PlacementDecision can be reused as membership changes. Its creation time gives the age
of that object, and the exact selection time for an individual cluster may be unknown.
Warning events are matched by involved object UID. Workload details follow controller UIDs
from a Deployment or Argo Rollout through ReplicaSets, from a CronJob
through Jobs, and from StatefulSets, DaemonSets and Jobs directly to Pods. A matching address
alone is marked as unverified. **Trace to hub** on a
spoke workload follows the owner chain back to AppliedManifestWork. The hub link requires
the originating OCM ClusterProfile UID and a matching hash of the hub server URL. A violation
report can also open the spoke's ConfigurationPolicy and its reported related objects.

## Fleet topology in Map

Open **Map** with the hub selected. Under **Scopes → Open Cluster Management**, **Fleet overview**
is enabled by default. It adds the hub and one card per ManagedCluster to the sources you have
selected in Headlamp. Each cluster card shows its hub and availability. Open it for the number of
ManifestWorks and apply failures in its cluster namespace. Counts show **Unknown** when a current
list is unavailable. Selecting a namespace includes its ManifestWorks and their distribution targets in the overview.

| To inspect | Follow in Map |
| --- | --- |
| Distribution to one cluster | Select a ManagedCluster such as `east` and choose **Show distribution for east**. Follow a PlacementDecision to its Placement, or open a ManifestWork addressed to `east`. Follow a ClusterProfile back to its binding, or inspect the selected cluster’s add-ons and their default, desired, and applied configurations. |
| What a Work applied | Choose **Trace this ManifestWork**. The Work detail keeps each manifest and its reported conditions. For a generated Work, the trace shows its ManifestWorkReplicaSet and referenced Placements. A verified live object appears once per connection. Each link opens the object through that connection. If the spoke is unavailable, a declaration shows what the Work requested and why the object could not be verified. A live Deployment leads to **Show owned ReplicaSets** and **Show owned Pods**. **Back to fleet overview** returns to the cluster cards. |
| All OCM objects | Enable **Fleet resources** for the installed OCM API groups and SIG Multicluster ClusterProfile and PlacementDecision objects. Discovery uses a served version for each kind. Profiles on one API server with the same inventory member ID link to the same member. |
| Kubernetes and third-party objects related to OCM | Enable **Related resources**. Follow relationships such as ManifestWorkReplicaSet to ManifestWork, add-on to agent, or policy binding to policy. Open a group's preview to reach its members. |

The distribution view can narrow a Work trace to the paths between a selected source and a
specific Pod. The shared URL identifies the connection and object UID. A replacement with
the same name requires a new trace. Related resources show metadata scan progress and the
last successful read per connection.

Select a Pod or workload to open its standard Headlamp details, including containers and events where applicable. The **OCM distribution** section links the object to the fleet. On a generic custom resource such as a Widget, open **OCM distribution** from the detail header to see its relationships. ManagedCluster, Placement, ManifestWork, ManifestWorkReplicaSet, ClusterManagementAddOn and hub Policies use their OCM detail views. On a managed cluster, Policy opens its local custom resource.
A temporary connection failure shows **Reconnecting** in the affected details until the next
successful read. A denied request, a missing object, or a changed owner UID is reported separately.
Cluster Inventory connections use their originating ClusterProfile and its UID. A Cluster API
connection alone does not establish an OCM registration. Static connections use the reported
cluster identity or advertised API server URL. Linking an AppliedManifestWork to its originating
hub also requires a matching hub URL hash.

The map uses the reader's list/watch permissions on the selected clusters. Only **Related resources** scans metadata across
resource kinds to find dependents known only by owner UID or controller labels. Across selected clusters at most four reverse lookups run at once. After the initial scan they rotate over five minutes. Named references and workload children are tracked separately.
Secret reads request metadata only. Readers with namespace-only permissions can select their
namespaces to request the corresponding lists directly.

## API access

| User | API and required access |
| --- | --- |
| Hub user | `get`, `list`, and `watch` on the OCM resources used by each view. ManagedCluster and ManifestWork use `v1`. ManagedClusterSet and ManagedClusterSetBinding use `v1beta2`. Placement, PlacementDecision, and the add-on APIs use `v1beta1`. ManifestWorkReplicaSet uses `v1alpha1`. |
| Placement simulation | Read the local ClusterManager. The hub must support authenticated access through `services/proxy` to its HTTPS placement service, for example `open-cluster-management-hub/cluster-manager-placement`. The proxy and debugger must allow GET for saved placements or POST for drafts on `/debug/placements/*`. The debugger checks `get` or `create` on Placements in the target namespace, respectively. |
| Score and policy reader | `get`, `list` and `watch` on `cluster.open-cluster-management.io/v1alpha1` AddOnPlacementScores and `policy.open-cluster-management.io/v1` Policies for the relevant views. |
| Registration reviewer | `list` on CertificateSigningRequests, `update` on `certificatesigningrequests/approval` and `approve` on the applicable signer (`kubernetes.io/kube-apiserver-client` or `open-cluster-management.io/grpc`). Hub acceptance requires `patch` on ManagedClusters and `update` on `managedclusters/accept` in `register.open-cluster-management.io`. |
| Work or configuration author | `create` on ManifestWorks in the target namespace for new work, or `patch` on the edited resource. The work webhook can also require `execute-as` for the chosen executor. |
| Cluster operator | `get` on Leases, `list` and `watch` on CSRs, and read access to the optional ManagedServiceAccount (authentication v1beta1) and ClusterPermission (rbac v1alpha1) APIs for their reports. Policy distribution also reads PlacementBindings and PlacementDecisions. |
| Distribution author | `create` on Placements and ManifestWorkReplicaSets in the chosen namespace. |
| Set administrator | `patch` on ManagedClusters, `create` and `delete` on ManagedClusterSetBindings, and the relevant OCM cluster set join and bind permissions. |
| Add-on administrator | `create`, `patch` and `delete` on ManagedClusterAddOns in the target cluster namespace. Configuration authors use `create` and `patch` on AddOnTemplates and AddOnDeploymentConfigs. |
| Governance author | `create` and `patch` on Policies and PlacementBindings (v1) and PolicySets and PolicyAutomations (v1beta1). Manual reruns require `patch` on PolicyAutomations. Reading placement paths requires access to all three kinds and PlacementDecisions. |
| Access administrator | `create` or `patch` on ManagedServiceAccounts and ClusterPermissions in the managed cluster namespace. TTL diagnostics read the manager Deployment and agent ManifestWorks with `list` and `watch` on the hub. RBAC delivery reads ManifestWorks in the managed cluster namespace and the owner link uses `get` on ClusterPermissions. |
| Resource editor | `patch` on the edited resource. Set management also uses `create` and `delete` on ManagedClusterSets. Work deletion requires `delete` on ManifestWorks. |
| Distribution reviewer | `list` and `watch` on Placements, PlacementDecisions, ManagedClusters, sets and bindings, policies, policy sets and bindings, add-on definitions, ManagedClusterAddOns and ManifestWorks in the relevant scopes. Replica set deletion requires `delete` on ManifestWorkReplicaSets. |
| FleetConfig reader | `list` and `watch` on Hubs and Spokes in `fleetconfig.open-cluster-management.io/v1beta1` on the controller connection. |
| Fleet Issues reader | The Argo CD and policy diagnostics lists below also feed Fleet Issues. AnsibleJob watches use the PolicyAutomation label and the namespaces containing visible automations. |
| Argo CD reader | `list` and `watch` on GitOpsClusters, ApplicationSets, Applications, ManagedClusters, Placements, PlacementDecisions, ManifestWorks and MulticlusterApplicationSetReports, and read access to the generator ConfigMaps. |
| Cluster Proxy reader | `list` and `watch` on ManagedProxyConfigurations and ManagedClusterAddOns. Service and heartbeat details read the corresponding Services and Leases. |
| Policy diagnostics reader | `list` and `watch` on Policies, PolicySets and PolicyAutomations. Job history reads `tower.ansible.com/v1alpha1` AnsibleJobs in the automation namespace. |
| Operator policy reader | Read access to `policy.open-cluster-management.io/v1beta1` OperatorPolicies on the corresponding spoke. |
| Agent diagnostics reader | `list` and `watch` on Deployments, ReplicaSets and Pods in the Klusterlet agent namespace on the connection running the agents. |
| Optional diagnostics | API discovery for proposed manifests. Read access to Events and Argo Rollouts for timelines, Nodes for placement checks, Namespaces and RBAC roles for grant checks, and Services, EndpointSlices and webhook configurations for endpoint diagnostics. Cleanup checks request metadata for configured resource types in the managed cluster namespace. |
| Trace reader | Read access to ClusterManagers and their Deployments on the hub, AppliedManifestWorks, Deployments, ReplicaSets, StatefulSets, DaemonSets, CronJobs, Jobs, Pods, ClusterClaims, `about.k8s.io/v1alpha1` ClusterProperties and ConfigurationPolicies on the spoke. Claim comparison reads Klusterlets on the agent connection. **Check connection** reads the selected connection's `/version`. |
| Headlamp discovery and Hub user | `get`, `list` and `watch` on the Hub's `multicluster.x-k8s.io/v1alpha1` ClusterProfiles in the namespaces used for discovery. |

**Go to cluster** uses [Cluster Inventory discovery](https://github.com/kubernetes-sigs/headlamp/blob/v0.47.0/docs/development/cluster-inventory.md).
Headlamp needs an OIDC client ID, issuer URL and non-empty scopes. The connection's
[discovery origin](https://github.com/kubernetes-sigs/headlamp/blob/v0.47.0/docs/development/plugins/functionality/index.md#discovered-clusters)
must refer to the same hub, namespace, name and UID as the readable OCM ClusterProfile.
A static connection with the same display name does not qualify.

With a direct connection, the managed cluster's API server must accept the user's OIDC
ID token. In the OCM solution, cluster-proxy can have the hub validate the token and
access the managed cluster as that user and their groups. The managed cluster's RBAC
determines what the user can read or change.

## License

Apache 2.0
