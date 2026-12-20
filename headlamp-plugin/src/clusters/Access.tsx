import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { ConditionsTable, Link, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import { YamlDiff } from '../common/ChangePreview';
import { conditionSummary } from '../common/conditionStatus';
import { connectionNamespaces } from '../common/connectionNamespaces';
import { elapsedTime } from '../common/duration';
import { Expandable } from '../common/Expandable';
import { accountDeadline, TokenExpiry, tokenFailure, TokenRotation } from '../common/Expiry';
import { CreateResource } from '../common/ResourceActions';
import {
  readableItems,
  ResourceErrorNotice,
  ResourceListResult,
  ResourceListState,
  scopedList,
} from '../common/ResourceState';
import { SpecEditor, toYaml } from '../common/SpecEditor';
import { useNow } from '../common/useNow';
import { workIssue, workState } from '../manifestwork/status';
import { WorkStateLabel } from '../manifestwork/WorkStateLabel';
import { list } from '../map/resources';
import {
  ClusterPermission,
  ManagedCluster,
  ManagedServiceAccount,
  ManifestWork,
} from '../resources';
import { EphemeralIdentity } from './EphemeralIdentity';
import { PermissionReview } from './PermissionReview';
import {
  executorBindings,
  expandBindings,
  isManagedAccount,
  managedAccountNames,
  ownedPermissionWorks,
  permissionRows,
  subjectPath,
} from './permissions';
import { permissionStatus } from './permissionStatus';
import { useManagedAccountNamespace } from './useManagedAccountNamespace';
export function Access({ cluster }: { cluster: ManagedCluster }) {
  const { t } = useTranslation();
  const scope = { clusters: [cluster.cluster], namespace: cluster.metadata.name };
  const accounts = scopedList(ManagedServiceAccount.useList(scope), cluster.cluster);
  const permissions = scopedList(ClusterPermission.useList(scope), cluster.cluster);
  return (
    <>
      <h4>ManagedServiceAccount</h4>
      <CreateAccess type={ManagedServiceAccount} owner={cluster} />
      {readableItems(accounts).some(
        a => typeof a.jsonData.spec?.ttlSecondsAfterCreation === 'number'
      ) && <EphemeralIdentity hub={cluster.cluster} member={cluster.metadata.name} />}
      <ResourceListState
        resource="ManagedServiceAccount"
        result={accounts}
        empty={t('No managed service accounts.')}
      >
        {items => <AccountTable accounts={items} />}
      </ResourceListState>
      <h4>ClusterPermission</h4>
      <CreateAccess type={ClusterPermission} owner={cluster} />
      <ResourceListState
        resource="ClusterPermission"
        result={permissions}
        empty={t('No cluster permissions.')}
      >
        {items =>
          items.map(item => (
            <div key={item.metadata.uid}>
              <h4>
                <Link kubeObject={item}>{item.metadata.name}</Link>
              </h4>
              <Permissions item={item} />
            </div>
          ))
        }
      </ResourceListState>
    </>
  );
}

// The clock lives here so that its ticks do not re-render the permissions below.
function AccountTable({ accounts }: { accounts: ManagedServiceAccount[] }) {
  const { t } = useTranslation();
  const now = useNow();
  return (
    <SimpleTable
      data={accounts}
      columns={[
        { label: t('Name'), getter: a => <Link kubeObject={a}>{a.metadata.name}</Link> },
        {
          label: t('Rotation'),
          getter: a => <TokenRotation account={a} now={now} />,
        },
        {
          label: t('Last refresh'),
          getter: a => a.jsonData.status?.tokenSecretRef?.lastRefreshTimestamp || '-',
        },
        {
          label: t('Token expiry'),
          getter: a => <TokenExpiry account={a} now={now} />,
        },
        {
          label: t('Account deletion eligibility'),
          getter: a => accountDeadline(a.jsonData) || '-',
        },
        {
          label: t('Conditions'),
          getter: a => {
            const failure = tokenFailure(a);
            if (failure) return <Alert severity="error">{failure}</Alert>;
            return (
              list(a.jsonData.status?.conditions)
                .map(c => [c.type, c.status, c.reason].join(' · '))
                .join(' / ') || '-'
            );
          },
        },
      ]}
    />
  );
}

function RelatedExecutors({
  item,
  rows,
  hasManagedAccount,
  works,
}: {
  item: ClusterPermission;
  rows: ReturnType<typeof permissionRows>;
  hasManagedAccount: boolean;
  works: ResourceListResult<ManifestWork>;
}) {
  const { t } = useTranslation();
  const {
    cluster,
    metadata: { namespace },
  } = item;

  const addon = useManagedAccountNamespace(cluster, namespace, hasManagedAccount);
  // Any read error leaves the executor matches incomplete, even with cached rows.
  const agentNamespace = hasManagedAccount && !addon.error ? addon.agentNamespace : undefined;
  const selectors = rows.some(r => r.selector);
  const ns = scopedList(
    K8s.ResourceClasses.Namespace.useList({ clusters: selectors ? [cluster] : [] })
  );
  const allowed = connectionNamespaces(cluster);
  const expanded = expandBindings(rows, readableItems(ns), allowed);
  const matches = readableItems(works).filter(w => {
    const account = w.jsonData.spec?.executor?.subject?.serviceAccount;
    return (
      account &&
      !w.metadata.deletionTimestamp &&
      w.cluster === cluster &&
      w.metadata.namespace === namespace &&
      executorBindings(expanded, account, agentNamespace).length
    );
  });
  return (
    <>
      {selectors && (!allowed || allowed.length > 0) && (
        <p>{t('Only permitted namespaces are included.')}</p>
      )}
      {ns.error && <ResourceErrorNotice resource="Namespace" error={ns.error} />}
      {hasManagedAccount && addon.error && (
        <ResourceErrorNotice resource="ManagedClusterAddOn" error={addon.error} />
      )}
      {hasManagedAccount && !agentNamespace && (
        <p>{t('Managed service account namespace unknown')}</p>
      )}
      <ResourceListState
        result={{ ...works, items: works.items ? matches : null }}
        resource="ManifestWork"
        empty={
          (hasManagedAccount && !agentNamespace) ||
          (selectors && (ns.error || !ns.items || ns.isFetching))
            ? t('Results are incomplete.')
            : t('No matching executors.')
        }
      >
        {rows =>
          rows.map(w => (
            <div key={w.metadata.uid}>
              <Link kubeObject={w}>{w.metadata.name}</Link> ·{' '}
              {w.jsonData.spec.executor.subject.serviceAccount.namespace}/
              {w.jsonData.spec.executor.subject.serviceAccount.name}
            </div>
          ))
        }
      </ResourceListState>
    </>
  );
}

export function Permissions({ item }: { item: ClusterPermission }) {
  const { t } = useTranslation();
  const { problems, pending, resources: reported, conditions } = permissionStatus(item.jsonData);
  const works = scopedList(
    ManifestWork.useList({ clusters: [item.cluster], namespace: item.metadata.namespace }),
    item.cluster
  );
  const delivery = ownedPermissionWorks(item, readableItems(works));
  const rows = permissionRows(item.jsonData.spec ?? {}, item.metadata.name);
  const accounts = managedAccountNames(rows);

  return (
    <div>
      {!!conditions.length && (
        <ConditionsTable
          resource={{ ...item.jsonData, status: { ...item.jsonData.status, conditions } }}
        />
      )}
      {pending && <Alert severity="info">{t('Waiting for RBAC Work')}</Alert>}
      {!!problems.length && (
        <Alert severity="error">
          {problems.map(p => (
            <div key={p}>{p}</div>
          ))}
        </Alert>
      )}
      <PermissionReview
        hub={item.cluster}
        member={item.metadata.namespace}
        name={item.metadata.name}
        spec={item.jsonData.spec ?? {}}
      />
      <h4>{t('RBAC delivery')}</h4>
      <ResourceListState
        result={{ ...works, items: works.items ? delivery : null }}
        resource="ManifestWork"
        empty={t('No RBAC Work found for this ClusterPermission.')}
      >
        {items =>
          items.map(work => {
            const issue = workIssue(work.jsonData);
            return (
              <div key={work.metadata.uid}>
                <Link kubeObject={work}>
                  {work.metadata.namespace}/{work.metadata.name}
                </Link>
                {' · '}
                <WorkStateLabel state={workState(work.jsonData)} />{' '}
                <Expandable title={t('Compare intended and delivered RBAC')}>
                  <PermissionComparison work={work} rows={rows} />
                </Expandable>
                {[issue?.reason, issue?.message].filter(Boolean).join(' · ')}
              </div>
            );
          })
        }
      </ResourceListState>
      {accounts.map(name => (
        <div key={name}>
          <Link
            routeName={ManagedServiceAccount.detailsRoute}
            params={{ cluster: item.cluster, namespace: item.metadata.namespace, name }}
          >
            ManagedServiceAccount/{name}
          </Link>
        </div>
      ))}
      <SimpleTable
        data={rows}
        columns={[
          { label: t('Kind'), datum: 'kind' },
          { label: t('Name'), datum: 'name' },
          { label: t('Namespace'), datum: 'scope' },
          { label: t('Subjects'), getter: r => r.subjects || '-' },
          {
            label: t('Role or rules'),
            getter: r =>
              r.reference ||
              r.rules.map((rule, i) => (
                <div key={i}>
                  {[
                    list(rule.verbs).join(','),
                    list(rule.apiGroups)
                      .map(g => g || 'core')
                      .join(','),
                    list(rule.resources).join(','),
                    list(rule.resourceNames).join(','),
                    list(rule.nonResourceURLs).join(','),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              )),
          },
        ]}
      />
      <Expandable title={t('Related ManifestWork executors')}>
        <RelatedExecutors
          works={works}
          item={item}
          rows={rows}
          hasManagedAccount={accounts.length > 0}
        />
      </Expandable>
      {reported && (
        <SimpleTable
          data={Object.keys(reported).flatMap(kind =>
            list(reported[kind]).map(row => ({ kind, row }))
          )}
          columns={[
            {
              label: t('Reported resource'),
              getter: r => [r.kind, r.row.namespace, r.row.name].filter(Boolean).join('/'),
            },
            {
              label: t('Conditions'),
              getter: r => conditionSummary(list(r.row.condition)),
            },
          ]}
        />
      )}
    </div>
  );
}
export function CreateAccess({
  type,
  owner,
}: {
  type: typeof ClusterPermission | typeof ManagedServiceAccount;
  owner?: ManagedCluster;
}) {
  const initial =
    type === ClusterPermission
      ? {
          roleBindings: [
            {
              namespace: 'default',
              roleRef: { kind: 'Role' },
              subjects: [{ kind: 'ServiceAccount', namespace: 'default', name: '' }],
            },
          ],
          roles: [
            {
              namespace: 'default',
              rules: [{ apiGroups: [''], resources: ['pods'], verbs: ['get', 'list'] }],
            },
          ],
        }
      : { rotation: { validity: '720h' } };
  return (
    <CreateResource
      type={type}
      owner={owner}
      disabled={!!owner?.metadata.deletionTimestamp}
      initial={initial}
    />
  );
}
export function AccountDetails({
  item,
  disabled,
}: {
  item: ManagedServiceAccount;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const now = useNow();
  const failure = tokenFailure(item);
  const deadline = accountDeadline(item.jsonData);
  return (
    <>
      <SpecEditor item={item} disabled={disabled} />
      {failure && (
        <Alert severity="error">
          {t('Token reporting failed')} · {failure}
        </Alert>
      )}
      <Expandable title={t('Affected permissions and executors')}>
        <AccountUsers item={item} />
      </Expandable>
      <TokenRotation account={item} now={now} />
      <p>
        {t('Last refresh')} · {item.jsonData.status?.tokenSecretRef?.lastRefreshTimestamp || '-'}
      </p>
      <p>
        {t('Token expiry')} · <TokenExpiry account={item} now={now} />
      </p>
      {typeof item.jsonData.spec?.ttlSecondsAfterCreation === 'number' && (
        <>
          <p>
            {t('Account deletion eligibility')} · {deadline || '-'}
          </p>
          {deadline && (
            <p>
              {Date.parse(deadline) > now ? t('Remaining') : t('Elapsed')} ·{' '}
              {elapsedTime(Math.abs(Date.parse(deadline) - now))}
            </p>
          )}
          <EphemeralIdentity hub={item.cluster} member={item.metadata.namespace} />
        </>
      )}
    </>
  );
}

function AccountUsers({ item }: { item: ManagedServiceAccount }) {
  const { t } = useTranslation();
  const scope = { clusters: [item.cluster], namespace: item.metadata.namespace };
  const grants = scopedList(ClusterPermission.useList(scope), item.cluster);
  const works = scopedList(ManifestWork.useList(scope), item.cluster);
  const { agentNamespace: ns } = useManagedAccountNamespace(item.cluster, item.metadata.namespace);
  const matches = [
    ...readableItems(grants).filter(g => {
      const rows = permissionRows(g.jsonData.spec ?? {}, g.metadata.name);
      return (
        managedAccountNames(rows).includes(item.metadata.name) ||
        (ns && executorBindings(rows, { namespace: ns, name: item.metadata.name }, ns).length > 0)
      );
    }),
    ...readableItems(works).filter(w => {
      const a = w.jsonData.spec?.executor?.subject?.serviceAccount;
      return ns && a?.namespace === ns && a.name === item.metadata.name;
    }),
  ];
  return (
    <>
      {(!ns || grants.error || works.error) && t('Results are incomplete.')}
      {matches.map(m => (
        <p key={m.metadata.uid}>
          {m.kind} · <Link kubeObject={m}>{m.metadata.name}</Link>
        </p>
      ))}
    </>
  );
}

function PermissionComparison({
  work,
  rows,
}: {
  work: ManifestWork;
  rows: ReturnType<typeof permissionRows>;
}) {
  const { t } = useTranslation();
  const selectors = rows.some(r => !!r.selector);
  const accounts = managedAccountNames(rows);
  const ns = scopedList(
    K8s.ResourceClasses.Namespace.useList({ clusters: selectors ? [work.cluster] : [] }),
    work.cluster
  );
  const { agentNamespace: agent } = useManagedAccountNamespace(
    work.cluster,
    work.metadata.namespace,
    accounts.length > 0
  );
  if (selectors && ns.error) return <ResourceErrorNotice resource="Namespace" error={ns.error} />;
  if (selectors && (!ns.items || ns.isFetching)) return <>{t('Loading…')}</>;
  if (accounts.length && !agent) return <>{t('Managed service account namespace unknown')}</>;
  const allowed = connectionNamespaces(work.cluster);
  const restricted = selectors && (!allowed || allowed.length > 0);
  const inScope = (scope: string) =>
    !restricted || !scope || scope === '-' || allowed?.includes(scope);
  const bindings = expandBindings(rows, readableItems(ns), allowed).filter(r => inScope(r.scope));
  const subjects = (entries: Record<string, any>[]) => entries.map(subjectPath).sort();
  const normalize = (entries: Record<string, any>[]) =>
    toYaml(
      entries.sort((a, b) =>
        [a.scope, a.kind, a.name].join('/').localeCompare([b.scope, b.kind, b.name].join('/'))
      )
    );
  return (
    <>
      {restricted && (
        <Alert severity="info">
          {t('Only RBAC in allowed namespaces and cluster-wide RBAC are compared.')}
        </Alert>
      )}
      <YamlDiff
        before={normalize(
          bindings.map(r => ({
            kind: r.kind,
            name: r.name,
            scope: r.scope,
            subjects: subjects(
              r.principals.map(s =>
                isManagedAccount(s) ? { ...s, kind: 'ServiceAccount', namespace: agent } : s
              )
            ),
            role: r.reference,
            rules: r.rules,
          }))
        )}
        after={normalize(
          list(work.jsonData.spec?.workload?.manifests)
            .filter(
              m => m.apiVersion === 'rbac.authorization.k8s.io/v1' && inScope(m.metadata.namespace)
            )
            .map(m => ({
              kind: m.kind,
              name: m.metadata.name,
              scope: m.metadata.namespace || '-',
              subjects: subjects(list(m.subjects)),
              role: m.roleRef ? m.roleRef.kind + '/' + m.roleRef.name : '',
              rules: m.rules ?? [],
            }))
        )}
      />
    </>
  );
}
