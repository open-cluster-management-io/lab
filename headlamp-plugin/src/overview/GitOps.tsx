import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { dequal as equal } from 'dequal/lite';
import { conditionSummary } from '../common/conditionStatus';
import ConnectionSections from '../common/ConnectionSections';
import { namespacedObjectLink } from '../common/CustomResourceLink';
import { Expandable } from '../common/Expandable';
import { namespaceAllowed } from '../common/namespaces';
import PlacementLink from '../common/PlacementLink';
import {
  hubListSettled,
  isResourceListLoading,
  readableItems,
  ResourceErrorNotice,
  ResourceListResult,
  scopedList,
  SourceStates,
} from '../common/ResourceState';
import { currentManifest, reportedConditions, workState } from '../manifestwork/status';
import {
  applicationGenerators,
  decisionGenerators,
  isPlacementGenerator,
  pullApplication,
  selectsDecision,
} from '../map/references';
import {
  apiGroup,
  appsGroup,
  clusterGroup,
  list,
  matchesSelector,
  placementLabel,
} from '../map/resources';
import { useDecisionReports } from '../placements/reports';
import {
  Application,
  ApplicationSet,
  GitOpsCluster,
  ManagedCluster,
  ManifestWork,
  MulticlusterApplicationSetReport,
  PlacementDecision,
} from '../resources';

function placementRef(item: GitOpsCluster) {
  const ref = item.jsonData.spec?.placementRef;
  if (ref?.kind !== 'Placement' || apiGroup(ref.apiVersion) !== clusterGroup || !ref.name) return;
  return { namespace: ref.namespace || item.metadata.namespace, name: ref.name };
}

function appSetOwner(app: Application) {
  return app.metadata.ownerReferences?.find(
    o => o.controller && o.kind === 'ApplicationSet' && apiGroup(o.apiVersion) === 'argoproj.io'
  );
}

// Fleet Issues and Argo CD both join all the sets on each watch update.
function indexDeliveries(apps: Application[], works: ManifestWork[]) {
  const bySet = new Map<string, Application[]>();
  const standalone: Application[] = [];
  const byPath = new Map<string, ManifestWork>();
  for (const work of works) {
    if (!work.metadata.deletionTimestamp)
      byPath.set([work.cluster, work.metadata.namespace, work.metadata.name].join('/'), work);
  }
  for (const app of apps) {
    const owner = appSetOwner(app);
    if (!owner) {
      if (pull(app)) standalone.push(app);
      continue;
    }
    const key = [app.cluster, app.metadata.namespace, owner.uid].join('/');
    if (!bySet.has(key)) bySet.set(key, []);
    bySet.get(key).push(app);
  }
  return {
    standalone: deliveries(standalone, byPath),
    forSet({ cluster, metadata: { namespace, name, uid } }: ApplicationSet) {
      const members = (uid && bySet.get([cluster, namespace, uid].join('/'))) || [];
      return deliveries(members, byPath, namespace + '/' + name);
    },
  };
}

export function appSetWork(
  set: ApplicationSet,
  applications: Application[],
  works: ManifestWork[]
) {
  return indexDeliveries(applications, works).forSet(set);
}

function expectedWork(app: Application) {
  const { name, uid, annotations } = app.metadata;
  const target = annotations?.[appsGroup + '/ocm-managed-cluster'];
  if (pull(app) && target && uid) return target + '/' + name + '-' + uid.slice(0, 5);
}

interface Delivery {
  app: Application;
  work?: ManifestWork;
  cluster: string;
}

function deliveries(
  related: Application[],
  byPath: Map<string, ManifestWork>,
  set?: string
): Delivery[] {
  return related.map(app => {
    const path = expectedWork(app);
    const work = path && byPath.get(app.cluster + '/' + path);
    const tags = work?.metadata.annotations;
    const owner = tags?.[appsGroup + '/hosting-applicationset'];
    if (
      work &&
      (!owner || owner === set) &&
      tags?.[appsGroup + '/hub-application-name'] === app.metadata.name &&
      tags?.[appsGroup + '/hub-application-namespace'] === app.metadata.namespace
    )
      return { app, work, cluster: work.metadata.namespace };
    return {
      app,
      cluster: pull(app)
        ? app.metadata.annotations?.[appsGroup + '/ocm-managed-cluster'] || '-'
        : app.jsonData.spec?.destination?.name || app.jsonData.spec?.destination?.server || '-',
    };
  });
}

function pull(app?: Application) {
  return pullApplication(app?.metadata.labels);
}

export function standalonePull(apps: Application[], works: ManifestWork[]) {
  return indexDeliveries(apps, works).standalone;
}

// The propagation controller rewrites these destination fields for in-cluster delivery.
function deliveredSpecMatches(payload?: Record<string, any>, source?: Record<string, any>) {
  if (equal(payload, source)) return true;
  if (!payload?.destination || !source?.destination) return false;
  const { name, server, ...rest } = payload.destination;
  if (
    !((name === 'in-cluster' && !server) || (server === 'https://kubernetes.default.svc' && !name))
  )
    return false;
  const destination = { ...source.destination };
  delete destination.name;
  delete destination.server;
  return equal({ ...payload, destination: rest }, { ...source, destination });
}

function hubRevisions(app: Application) {
  const sources = list(app.jsonData.spec?.sources);
  const sync = app.jsonData.status?.sync;
  const revisions = list<string>(sync?.revisions);
  if (!sources.length && !revisions.length) return sync?.revision;
  return Array.from({ length: Math.max(sources.length, revisions.length) }, (_, index) => {
    const source = sources[index];
    const observed =
      revisions[index] || (sources.length === 1 && !revisions.length && sync?.revision);
    return [source?.repoURL, source?.targetRevision || '-', observed || '-']
      .filter(Boolean)
      .join(' → ');
  }).join(' / ');
}

export function deliveryStatus({ work, app }: Delivery) {
  const status = app?.jsonData.status;
  if (!work && !pull(app))
    return {
      source: 'Hub',
      syncStatus: status?.sync?.status,
      healthStatus: status?.health?.status,
      syncRevision: hubRevisions(app),
      operationStatePhase: status?.operationState?.phase,
      operationStateStartedAt: status?.operationState?.startedAt,
    };
  const data = work?.jsonData;
  const namespace =
    app.metadata.annotations?.[appsGroup + '/ocm-managed-cluster-app-namespace'] ||
    app.metadata.namespace;
  const payload = list(data?.spec?.workload?.manifests).filter(
    m =>
      m.kind === 'Application' &&
      apiGroup(m.apiVersion) === 'argoproj.io' &&
      m.metadata?.name === app.metadata.name &&
      m.metadata?.namespace === namespace
  );
  if (
    work &&
    app.jsonData.spec &&
    (payload.length !== 1 || !deliveredSpecMatches(payload[0].spec, app.jsonData.spec))
  ) {
    return { source: 'Spoke', pending: true };
  }
  const generation = data?.metadata?.generation;
  const manifests = list(data?.status?.resourceStatus?.manifests).filter(m => {
    const meta = m.resourceMeta;
    return (
      (meta?.kind === 'Application' || meta?.resource === 'applications') &&
      meta.group === 'argoproj.io' &&
      app?.metadata.name === meta.name &&
      meta.namespace === namespace
    );
  });
  const row = manifests.length === 1 ? manifests[0] : undefined;
  const synced = list<{ type: string; status: string; observedGeneration?: number }>(
    row?.conditions
  ).find(c => c.type === 'StatusFeedbackSynced');
  const current =
    row &&
    !work?.metadata.deletionTimestamp &&
    !list(row.conditions).some(c => c.type === 'Applied' && c.status !== 'True') &&
    currentManifest(generation, row.conditions) &&
    (!synced ||
      (synced.status === 'True' &&
        reportedConditions(generation, row.conditions).includes(synced)));
  const values = list(current ? row.statusFeedback?.values : []);
  const value = (name: string) => values.find(v => v.name === name)?.fieldValue?.string;
  return {
    source: 'Spoke',
    syncStatus: value('syncStatus'),
    healthStatus: value('healthStatus'),
    syncRevision: value('syncRevision'),
    operationStatePhase: value('operationStatePhase'),
    operationStateStartedAt: value('operationStateStartedAt'),
  };
}

export function pullTargetCheck(
  members: ResourceListResult<ManagedCluster>,
  works: ResourceListResult<ManifestWork>
) {
  const targets = new Map((members.items ?? []).map(c => [c.cluster + '/' + c.metadata.name, c]));
  return ({ app, cluster, work }: Delivery) => {
    if (!pull(app) || app.metadata.deletionTimestamp) return;
    if (!app.metadata.annotations?.[appsGroup + '/ocm-managed-cluster'])
      return 'Missing pull target';
    const hub = app.cluster;
    if (!hubListSettled(members, hub)) return;
    const member = targets.get(hub + '/' + cluster);
    if (!member) return 'Pull target not registered';
    if (member.metadata.labels?.['local-cluster']?.toLowerCase() === 'true')
      return 'Skipped for local cluster';
    if (
      work ||
      member.metadata.deletionTimestamp ||
      !expectedWork(app) ||
      !hubListSettled(works, hub)
    )
      return;
    const allowed = K8s.cluster.getAllowedNamespaces(hub);
    if (namespaceAllowed(allowed, cluster)) return 'No matching ManifestWork';
  };
}

export function gitOpsProblems(
  apps: Application[],
  works: ManifestWork[],
  sets: ApplicationSet[],
  reports: MulticlusterApplicationSetReport[],
  integrations: GitOpsCluster[],
  check: ReturnType<typeof pullTargetCheck>
) {
  const issues: {
    item: Application | MulticlusterApplicationSetReport;
    target: string;
    state: string;
    reason: string;
  }[] = [];
  const activeApps = apps.filter(a => !a.metadata.deletionTimestamp);
  const key = (cluster: string, ns: string, name: string) => [cluster, ns, name].join('/');
  const bySet = new Map(
    reports
      .filter(r => !r.metadata.deletionTimestamp)
      .map(r => [key(r.cluster, r.metadata.namespace, r.metadata.name), r])
  );
  const integrated = new Set(
    integrations.map(g => key(g.cluster, g.jsonData.spec?.argoServer?.argoNamespace, ''))
  );
  const add = (row: Delivery, report?: MulticlusterApplicationSetReport) => {
    const { app, work, cluster: target } = row;
    const path = expectedWork(app);
    const problem = check(row);
    if (problem) {
      if (problem !== 'Skipped for local cluster')
        issues.push({
          item: app,
          target,
          state: problem,
          reason: path || appsGroup + '/ocm-managed-cluster',
        });
      return;
    }
    // Only fall back to the aggregate if we cannot verify the Work directly.
    const fallback =
      !work &&
      path &&
      list(report?.jsonData.statuses?.clusterConditions).find(
        c =>
          c.cluster === target &&
          c.app === app.metadata.namespace + '/' + app.metadata.name + '/' + path
      );
    const status = fallback || deliveryStatus(row);
    if (status.pending) {
      issues.push({
        item: app,
        target,
        state: 'Waiting for Work update',
        reason: work.metadata.name,
      });
      return;
    }
    const { syncStatus, healthStatus, operationStatePhase, syncRevision } = status;
    const failed = ['Failed', 'Error'].includes(operationStatePhase);
    const unhealthy = ['Degraded', 'Missing'].includes(healthStatus);
    if (!failed && !unhealthy && syncStatus !== 'OutOfSync') return;
    issues.push({
      item: fallback ? report : app,
      target,
      state: failed ? 'GitOps operation failed' : unhealthy ? healthStatus : 'OutOfSync',
      reason: [app.metadata.name, syncStatus, healthStatus, operationStatePhase, syncRevision]
        .filter(Boolean)
        .join(' · '),
    });
  };
  const index = indexDeliveries(activeApps, works);
  for (const row of index.standalone) add(row);
  for (const set of sets) {
    if (set.metadata.deletionTimestamp) continue;
    const { namespace, name } = set.metadata;
    const report = bySet.get(key(set.cluster, namespace, name));
    const generators = applicationGenerators(set.jsonData.spec?.generators);
    const related =
      !!report ||
      generators.some(
        g =>
          g.clusterDecisionResource?.configMapRef ||
          ((g.clusters || g.list) && integrated.has(key(set.cluster, namespace, '')))
      );
    for (const row of index.forSet(set)) if (related || pull(row.app)) add(row, report);
  }
  return issues;
}

function Deliveries({
  rows,
  incomplete,
  check,
}: {
  rows: Delivery[];
  incomplete: boolean;
  check: ReturnType<typeof pullTargetCheck>;
}) {
  const { t } = useTranslation();
  return (
    <SimpleTable
      data={rows.map(row => {
        const problem = check(row);
        return { ...row, problem, ...(problem ? {} : deliveryStatus(row)) };
      })}
      emptyMessage={incomplete ? t('Results are incomplete.') : t('No visible deliveries.')}
      columns={[
        { label: t('Destination'), datum: 'cluster' },
        { label: 'Application', getter: r => namespacedObjectLink(r.app) },
        {
          label: t('Status source'),
          getter: r => (r.problem ? '-' : r.source === 'Spoke' ? t('Spoke feedback') : t('Hub')),
        },
        {
          label: t('Sync'),
          getter: r =>
            r.problem
              ? t(r.problem)
              : r.pending
              ? t('Waiting for Work update')
              : r.syncStatus || t('Unknown'),
        },
        { label: t('Health'), getter: r => r.healthStatus || t('Unknown') },
        {
          label: 'Prune',
          getter: r => {
            const auto = r.app.jsonData.spec?.syncPolicy?.automated;
            const pending = list(r.app.jsonData.status?.resources)
              .filter(o => o.requiresPruning)
              .map(o => [o.kind, o.namespace, o.name].filter(Boolean).join('/'));
            return [
              auto?.prune && auto.enabled !== false ? t('Enabled') : t('Disabled'),
              ...pending,
            ].join(' · ');
          },
        },
        { label: t('Revision'), getter: r => r.syncRevision || '-' },
        {
          label: t('Operation'),
          getter: r =>
            [r.operationStatePhase, r.operationStateStartedAt].filter(Boolean).join(' · ') || '-',
        },
        {
          label: 'ManifestWork',
          getter: r => (r.work ? <Link kubeObject={r.work}>{r.work.metadata.name}</Link> : '-'),
        },
        { label: t('Work status'), getter: r => (r.work ? t(workState(r.work.jsonData)) : '-') },
      ]}
    />
  );
}

function Aggregate({ report }: { report: MulticlusterApplicationSetReport }) {
  const { t } = useTranslation();
  const statuses = report.jsonData.statuses;
  const summary = statuses?.summary;
  return (
    <>
      <h4>MulticlusterApplicationSetReport · {namespacedObjectLink(report)}</h4>
      {summary && (
        <p>
          {t('Synced')} {summary.synced || '-'} · {t('Not synced')} {summary.notSynced || '-'} ·{' '}
          {t('Healthy')} {summary.healthy || '-'} · {t('Not healthy')} {summary.notHealthy || '-'} ·{' '}
          {t('In progress')} {summary.inProgress || '-'}
        </p>
      )}
      <SimpleTable
        data={list(statuses?.clusterConditions)}
        emptyMessage={t('No cluster reports.')}
        columns={[
          { label: t('Cluster'), datum: 'cluster' },
          { label: 'Application', getter: r => r.app || '-' },
          { label: t('Sync'), getter: r => r.syncStatus || t('Unknown') },
          { label: t('Health'), getter: r => r.healthStatus || t('Unknown') },
          { label: t('Revision'), getter: r => r.syncRevision || '-' },
          {
            label: t('Operation'),
            getter: r =>
              [r.operationStatePhase, r.operationStateStartedAt].filter(Boolean).join(' · ') || '-',
          },
          {
            label: t('Conditions'),
            getter: r =>
              list(r.conditions)
                .map(c => [c.type, c.message].filter(Boolean).join(' · '))
                .join(' / ') || '-',
          },
        ]}
      />
    </>
  );
}

interface PlacementTarget {
  namespace: string;
  name: string;
  clusters: string[];
}

function hasWrongKeys(data: Record<string, string>) {
  return data?.statusListKey !== 'decisions' || data?.matchKey !== 'clusterName';
}

export function generatorTargets(
  generator: Record<string, any>,
  namespace: string,
  targets: PlacementTarget[],
  reports: PlacementDecision[]
) {
  return targets.filter(
    target =>
      target.namespace === namespace &&
      reports.some(
        d =>
          d.metadata.namespace === namespace &&
          d.metadata.labels?.[placementLabel] === target.name &&
          selectsDecision(generator, d)
      )
  );
}

function RelatedApplications({
  set,
  configName,
  targets,
  deliveries,
  members,
  future,
}: {
  members: ManagedCluster[];
  future: boolean;
  set: ApplicationSet;
  configName: string;
  targets: PlacementTarget[];
  deliveries: Delivery[];
}) {
  const { t } = useTranslation();
  const [config, error] = K8s.ResourceClasses.ConfigMap.useGet(configName, set.metadata.namespace, {
    cluster: set.cluster,
  });
  if (error)
    return (
      <ResourceErrorNotice
        resource={'ConfigMap/' + set.metadata.namespace + '/' + configName}
        error={error}
      />
    );
  if (!config) return <p>{t('Loading…')}</p>;
  if (!isPlacementGenerator(config.jsonData.data)) return null;
  if (hasWrongKeys(config.jsonData.data))
    return (
      <p>
        {configName} · {t('Check generator keys')} · statusListKey=decisions / matchKey=clusterName
      </p>
    );

  const uncertain = future || applicationGenerators(set.jsonData.spec?.generators).length !== 1;
  const destination = (value: string) => {
    if (!value.includes('://')) return value;
    const matches = members.filter(
      m =>
        !m.metadata.deletionTimestamp &&
        list(m.jsonData.spec?.managedClusterClientConfigs).some(
          c => c.url?.replace?.(/\/$/, '') === value.replace(/\/$/, '')
        )
    );
    return matches.length === 1 ? matches[0].metadata.name : undefined;
  };
  const clusters = new Set(targets.flatMap(r => r.clusters));
  return (
    <div>
      <p>
        ApplicationSet {namespacedObjectLink(set)} · {targets.map(r => r.name).join(', ')} ·{' '}
        {configName}
      </p>
      {future && <p>{t('Possible match after the first decision')}</p>}
      <DeletionPolicy set={set} />
      {deliveries.map(({ app, work, cluster }) => {
        const target = destination(cluster);
        return (
          <div key={app.metadata.uid}>
            Application {namespacedObjectLink(app)} · {cluster}
            {!target
              ? ' · ' + t('Unknown')
              : clusters.has(target) && (
                  <strong>
                    {' '}
                    · {uncertain ? t('Potentially affected') : t('Target changed')} · {target}
                  </strong>
                )}
            {work && (
              <>
                {' '}
                ·{' '}
                <Link kubeObject={work}>
                  ManifestWork {work.metadata.namespace}/{work.metadata.name}
                </Link>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

function RelatedGitOps({ hub, targets }: { hub: string; targets: PlacementTarget[] }) {
  const { t } = useTranslation();
  const clusters = [hub];
  const namespace = [...new Set(targets.map(r => r.namespace))];
  const members = scopedList(ManagedCluster.useList({ clusters }));
  const integrations = scopedList(GitOpsCluster.useList({ clusters }), hub);
  const sets = scopedList(ApplicationSet.useList({ clusters, namespace }), hub);
  const apps = scopedList(Application.useList({ clusters, namespace }), hub);
  const works = scopedList(ManifestWork.useList({ clusters }), hub);
  const reports = useDecisionReports(hub, namespace);
  const index = indexDeliveries(readableItems(apps), readableItems(works));
  const sources = {
    ManagedCluster: members,
    GitOpsCluster: integrations,
    ApplicationSet: sets,
    Application: apps,
    ManifestWork: works,
    [reports.resource]: reports,
  };
  return (
    <>
      <p>
        {t(
          'These are related deployments. Other generators and sync policies can keep applications in place.'
        )}
      </p>
      <SourceStates results={sources} />
      {targets.some(
        r =>
          !reports.items?.some(
            d =>
              d.metadata.namespace === r.namespace && d.metadata.labels?.[placementLabel] === r.name
          )
      ) && <p>{t('Generator matches require current PlacementDecisions.')}</p>}
      {readableItems(integrations).map(item => {
        const ref = placementRef(item);
        if (!ref || !targets.some(r => r.namespace === ref.namespace && r.name === ref.name))
          return null;
        return (
          <p key={item.metadata.uid}>
            GitOpsCluster {namespacedObjectLink(item)} · {ref.namespace}/{ref.name}
          </p>
        );
      })}
      {readableItems(sets).flatMap(set => {
        const matches = new Map<string, Set<PlacementTarget>>();
        const future = new Set<string>();
        for (const generator of decisionGenerators(set.jsonData.spec?.generators)) {
          if (!generator.configMapRef) continue;
          for (const target of targets) {
            if (
              target.namespace !== set.metadata.namespace ||
              generator.name ||
              !generator.labelSelector ||
              reports.error ||
              !reports.items ||
              reports.items.some(
                d =>
                  d.metadata.labels?.[placementLabel] === target.name &&
                  d.metadata.namespace === target.namespace
              )
            )
              continue;
            if (!matchesSelector({ [placementLabel]: target.name }, generator.labelSelector))
              continue;
            future.add(generator.configMapRef);
            if (!matches.has(generator.configMapRef))
              matches.set(generator.configMapRef, new Set());
            matches.get(generator.configMapRef).add(target);
          }
          for (const target of generatorTargets(
            generator,
            set.metadata.namespace,
            targets,
            reports.items ?? []
          )) {
            if (!matches.has(generator.configMapRef))
              matches.set(generator.configMapRef, new Set());
            matches.get(generator.configMapRef).add(target);
          }
        }
        return [...matches].map(([configName, matched]) => (
          <RelatedApplications
            key={set.metadata.uid + '/' + configName}
            set={set}
            configName={configName}
            targets={[...matched]}
            members={members.error ? [] : readableItems(members)}
            future={future.has(configName)}
            deliveries={index.forSet(set)}
          />
        ));
      })}
    </>
  );
}

export function GitOpsImpact({ hub, targets }: { hub: string; targets: PlacementTarget[] }) {
  const { t } = useTranslation();
  return (
    <Expandable title={t('Related GitOps deployments')}>
      <RelatedGitOps hub={hub} targets={targets} />
    </Expandable>
  );
}

function Generator({
  item,
  generator,
  decisions,
  integrations,
}: {
  item: ApplicationSet;
  generator: Record<string, any>;
  decisions: PlacementDecision[];
  integrations: GitOpsCluster[];
}) {
  const { t } = useTranslation();
  const { namespace } = item.metadata;
  const hub = item.cluster;
  const [config, error] = K8s.ResourceClasses.ConfigMap.useGet(generator.configMapRef, namespace, {
    cluster: hub,
  });
  if (error)
    return <ResourceErrorNotice resource={'ConfigMap/' + generator.configMapRef} error={error} />;
  if (!config) return <p>{t('Loading…')}</p>;
  const data = config.jsonData.data;
  if (!isPlacementGenerator(data))
    return (
      <p>
        {generator.configMapRef} · {t('Not an OCM placement generator.')}
      </p>
    );
  if (hasWrongKeys(data))
    return (
      <p>
        {generator.configMapRef} · {t('Check generator keys')} · statusListKey=decisions /
        matchKey=clusterName
      </p>
    );
  const matches = decisions.filter(
    d => d.metadata.namespace === namespace && selectsDecision(generator, d)
  );
  if (!matches.length)
    return (
      <p>
        {generator.configMapRef} · {t('No visible decisions')}
      </p>
    );
  return (
    <>
      {matches.map(d => {
        const placement = d.metadata.labels?.[placementLabel];
        const gitops = integrations.filter(g => {
          const ref = placementRef(g);
          return ref?.namespace === namespace && ref.name === placement;
        });
        return (
          <p key={d.metadata.uid}>
            {gitops.map(g => (
              <span key={g.metadata.uid}>{namespacedObjectLink(g)} → </span>
            ))}
            <PlacementLink hub={hub} namespace={namespace} name={placement} /> · {d.metadata.name} ·{' '}
            {d.decisions.map(c => c.clusterName).join(', ') || t('No clusters selected.')}
          </p>
        );
      })}
    </>
  );
}

function GitOpsHub({ hub }: { hub: string }) {
  const { t } = useTranslation();
  const scope = { clusters: [hub] };
  const members = scopedList(ManagedCluster.useList(scope), hub);
  const integrations = scopedList(GitOpsCluster.useList(scope), hub);
  const sets = scopedList(ApplicationSet.useList(scope), hub);
  const apps = scopedList(Application.useList(scope), hub);
  const works = scopedList(ManifestWork.useList(scope), hub);
  const aggregates = scopedList(MulticlusterApplicationSetReport.useList(scope), hub);
  const reports = useDecisionReports(hub);
  const check = pullTargetCheck(members, works);
  const results = {
    ManagedCluster: members,
    GitOpsCluster: integrations,
    ApplicationSet: sets,
    Application: apps,
    ManifestWork: works,
    MulticlusterApplicationSetReport: aggregates,
    ...reports.sources,
  };
  const sources = readableItems(integrations);
  const applications = readableItems(apps).filter(a => a.cluster === hub);
  const workloads = readableItems(works).filter(w => w.cluster === hub);
  const { standalone, forSet } = indexDeliveries(applications, workloads);
  const bySet = new Map(
    readableItems(aggregates).map(r => [r.metadata.namespace + '/' + r.metadata.name, r])
  );
  const paths = readableItems(sets).flatMap(item => {
    const { namespace, name } = item.metadata;
    const all = applicationGenerators(item.jsonData.spec?.generators);
    const generators = all.map(g => g.clusterDecisionResource).filter(g => g?.configMapRef);
    const other = [
      ...new Set(all.flatMap(g => (g.clusters ? ['Clusters'] : g.list ? ['List'] : []))),
    ];
    const rows = forSet(item);
    const key = namespace + '/' + name;
    const report = bySet.get(key);
    bySet.delete(key);
    const integrated = sources.some(g => g.jsonData.spec?.argoServer?.argoNamespace === namespace);
    if (
      !generators.length &&
      !report &&
      !rows.some(r => r.work || pull(r.app)) &&
      !(integrated && other.length)
    )
      return [];
    return [{ item, generators, other, rows, report }];
  });
  const incomplete = Object.values(results).some(r => r.error || isResourceListLoading(r));
  return (
    <>
      <SourceStates results={results} />
      <SimpleTable
        data={sources}
        emptyMessage={incomplete ? t('Results are incomplete.') : t('No GitOps clusters found.')}
        columns={[
          { label: 'GitOpsCluster', getter: namespacedObjectLink },
          {
            label: 'Placement',
            getter: g => {
              const ref = placementRef(g);
              return ref ? (
                <PlacementLink hub={hub} {...ref}>
                  {ref.namespace}/{ref.name}
                </PlacementLink>
              ) : (
                t('Unknown')
              );
            },
          },
          { label: 'Argo CD', getter: g => g.jsonData.spec?.argoServer?.argoNamespace || '-' },
          {
            label: t('Status'),
            getter: g =>
              [g.jsonData.status?.phase, g.jsonData.status?.message].filter(Boolean).join(' · ') ||
              '-',
          },
        ]}
      />
      <p>
        {t(
          'Generator matches show selected clusters. Application ownership and Work annotations identify deliveries. A push deployment may have no Work.'
        )}
      </p>
      {!paths.length && !standalone.length && !bySet.size && !incomplete && (
        <p>{t('No OCM applications found.')}</p>
      )}
      {!!standalone.length && (
        <>
          <h3>{t('Standalone pull applications')}</h3>
          <Deliveries check={check} rows={standalone} incomplete={incomplete} />
        </>
      )}
      {paths.map(({ item, generators, other, rows, report }) => (
        <div key={item.metadata.uid}>
          <h3>{namespacedObjectLink(item)}</h3>
          <DeletionPolicy set={item} />
          {!!other.length && (
            <p>
              {t('Generators')} · {other.join(', ')}
            </p>
          )}
          <p>{conditionSummary(list(item.jsonData.status?.conditions))}</p>
          {generators.map((generator, i) => (
            <Generator
              key={i}
              item={item}
              generator={generator}
              decisions={reports.items ?? []}
              integrations={sources}
            />
          ))}
          <Deliveries check={check} rows={rows} incomplete={incomplete} />
          {report && <Aggregate report={report} />}
        </div>
      ))}
      {[...bySet.values()].map(report => (
        <Aggregate key={report.metadata.uid} report={report} />
      ))}
    </>
  );
}

export function GitOps() {
  return <ConnectionSections title="Argo CD">{hub => <GitOpsHub hub={hub} />}</ConnectionSections>;
}

function DeletionPolicy({ set }: { set: ApplicationSet }) {
  const { t } = useTranslation();
  const policy = set.jsonData.spec?.syncPolicy;
  const mode = policy?.applicationsSync;
  return (
    <p>
      applicationsSync · {mode || t('Default')} ·{' '}
      {['create-only', 'create-update'].includes(mode)
        ? t('The set policy retains applications removed from generator results.')
        : ['sync', 'create-delete'].includes(mode)
        ? t('The set policy allows application deletion.')
        : t('Application deletion depends on the controller policy.')}
      {' · '}preserveResourcesOnDeletion · {String(policy?.preserveResourcesOnDeletion ?? false)} ·{' '}
      {policy?.preserveResourcesOnDeletion
        ? t('Generated applications are configured to preserve child resources.')
        : t('Check application finalizers for cascading deletion.')}
    </p>
  );
}
