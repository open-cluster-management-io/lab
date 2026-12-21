import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import { Permissions } from '../clusters/Access';
import {
  Account,
  executorBindings,
  expandBindings,
  managedAccountNames,
  permissionRows,
} from '../clusters/permissions';
import { useManagedAccountNamespace } from '../clusters/useManagedAccountNamespace';
import { connectionNamespaces } from '../common/connectionNamespaces';
import { Expandable } from '../common/Expandable';
import {
  readableItems,
  ResourceErrorNotice,
  ResourceListState,
  scopedList,
} from '../common/ResourceState';
import { ClusterPermission, ManifestWork } from '../resources';
import { currentConditions, currentManifests, manifestName } from './status';

export function executorFailures(work: ManifestWork) {
  const data = work.jsonData;
  return [
    { name: work.metadata.name, conditions: currentConditions(data) },
    ...currentManifests(data).map(m => ({ name: manifestName(m), conditions: m.conditions })),
  ].flatMap(row =>
    row.conditions
      .filter(
        c =>
          c.type === 'Applied' &&
          c.status === 'False' &&
          /not allowed to apply|forbidden|unauthorized|permission denied|access denied|not authorized/i.test(
            [c.reason, c.message].join(' ')
          )
      )
      .map(c => [row.name, c.reason, c.message].filter(Boolean).join(' · '))
  );
}

export function RelatedPermissions({
  work,
  account,
}: {
  work: { cluster: string; metadata: { namespace?: string } };
  account: Account;
}) {
  const { t } = useTranslation();
  const namespace = work.metadata.namespace;
  const result = scopedList(
    ClusterPermission.useList({ clusters: [work.cluster], namespace }),
    work.cluster
  );
  const addon = useManagedAccountNamespace(work.cluster, namespace);
  const addonNamespace = addon.agentNamespace;
  const ns = scopedList(
    K8s.ResourceClasses.Namespace.useList({
      clusters: readableItems(result).some(g =>
        g.jsonData.spec?.roleBindings?.some(r => r.namespaceSelector)
      )
        ? [work.cluster]
        : [],
    })
  );
  const allowed = connectionNamespaces(work.cluster);
  const scopesMissing = !!ns.error || !!ns.isFetching;
  let unresolved = false;
  const matches = readableItems(result).flatMap(item => {
    if (
      item.cluster !== work.cluster ||
      item.metadata.namespace !== namespace ||
      item.metadata.deletionTimestamp
    )
      return [];
    const rows = permissionRows(item.jsonData.spec ?? {}, item.metadata.name);
    if (!addonNamespace && managedAccountNames(rows).includes(account.name)) unresolved = true;
    const bindings = executorBindings(
      expandBindings(rows, readableItems(ns), allowed),
      account,
      addonNamespace
    );
    return bindings.length ? [{ item, bindings }] : [];
  });
  return (
    <>
      <p>
        {t(
          'Matching bindings describe intended permissions. Effective access depends on the spoke.'
        )}
      </p>
      {(!allowed || allowed.length > 0) && <p>{t('Only permitted namespaces are included.')}</p>}
      {ns.error && <ResourceErrorNotice resource="Namespace" error={ns.error} />}
      {unresolved && <p>{t('Managed service account namespace unknown')}</p>}
      {unresolved && addon.error && (
        <ResourceErrorNotice resource="ManagedClusterAddOn" error={addon.error} />
      )}
      <ResourceListState
        resource="ClusterPermission"
        result={{ ...result, items: result.items ? matches : null }}
        empty={
          unresolved || scopesMissing
            ? t('Results are incomplete.')
            : t('No matching ClusterPermission bindings.')
        }
      >
        {rows =>
          rows.map(({ item, bindings }) => (
            <div key={item.metadata.uid}>
              <Link kubeObject={item}>{item.metadata.name}</Link>
              <SimpleTable
                data={bindings}
                columns={[
                  { label: t('Kind'), datum: 'kind' },
                  { label: t('Name'), datum: 'name' },
                  { label: t('Namespace'), datum: 'scope' },
                  { label: t('Subjects'), datum: 'subjects' },
                  { label: t('Role or rules'), getter: r => r.reference || '-' },
                ]}
              />
              <Expandable title={t('Rules and reported resources')}>
                <Permissions item={item} />
              </Expandable>
            </div>
          ))
        }
      </ResourceListState>
    </>
  );
}

export function ExecutorDiagnostics({ work }: { work: ManifestWork }) {
  const { t } = useTranslation();
  const account = work.jsonData.spec?.executor?.subject?.serviceAccount;
  const failures = executorFailures(work);
  return (
    <>
      {failures.map((message, i) => (
        <Alert key={i} severity="error">
          {t('Apply permission denied')} · {work.metadata.namespace} ·{' '}
          {account ? account.namespace + '/' + account.name : t('Work agent')} · {message}
        </Alert>
      ))}
      {account?.name && account.namespace && (
        <Expandable
          title={t('Executor permissions') + ' · ' + account.namespace + '/' + account.name}
        >
          <RelatedPermissions work={work} account={account} />
        </Expandable>
      )}
    </>
  );
}
