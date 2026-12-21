import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Alert } from '@mui/material';
import { connectionNamespaces } from '../common/connectionNamespaces';
import { Expandable } from '../common/Expandable';
import { ResourceErrorNotice, scopedList } from '../common/ResourceState';
import { list } from '../map/resources';
import { expandBindings, permissionRows } from './permissions';
import { SpokeConnections } from './SpokeConnections';

export function PermissionReview({
  hub,
  member,
  name,
  spec,
}: {
  hub: string;
  member: string;
  name: string;
  spec: Record<string, any>;
}) {
  const { t } = useTranslation();
  const rows = permissionRows(spec, name);
  const all = [
    ...list(spec.roleBindings),
    ...list(spec.clusterRoleBindings),
    ...list([spec.clusterRoleBinding]),
  ];
  const external = rows.filter(
    r =>
      r.reference &&
      !r.selector &&
      !rows.some(
        x =>
          x.kind + '/' + x.name === r.reference && (x.kind === 'ClusterRole' || r.scope === x.scope)
      )
  );
  return (
    <>
      {spec.clusterRoleBindings?.length > 0 && spec.clusterRoleBinding && (
        <Alert severity="warning">{t('clusterRoleBindings overrides clusterRoleBinding')}</Alert>
      )}
      {all.some(b => b.subject && b.subjects?.length) && (
        <Alert severity="warning">{t('subjects overrides subject')}</Alert>
      )}
      {all
        .filter(b => b.namespaceSelector)
        .map((b, i) => (
          <p key={i}>
            {t('Generated binding and role names')} · {b.name || '-'} / {b.roleRef?.name || '-'} →{' '}
            {name}
          </p>
        ))}
      {rows.some(r => r.selector) && (
        <Expandable title={t('Matching hub namespaces')}>
          <Scopes rows={rows} hub={hub} />
        </Expandable>
      )}
      {!!external.length && (
        <Expandable title={t('Check existing roles on the spoke')}>
          <SpokeConnections hub={hub} member={member}>
            {connection =>
              external.map((r, i) => (
                <RoleCheck key={i} cluster={connection} scope={r.scope} reference={r.reference} />
              ))
            }
          </SpokeConnections>
        </Expandable>
      )}
    </>
  );
}
function Scopes({ rows, hub }: { rows: ReturnType<typeof permissionRows>; hub: string }) {
  const { t } = useTranslation();
  const ns = scopedList(K8s.ResourceClasses.Namespace.useList({ clusters: [hub] }));
  if (ns.error) return <ResourceErrorNotice resource="Namespace" error={ns.error} />;
  if (!ns.items || ns.isFetching) return <>{t('Loading…')}</>;
  const allowed = connectionNamespaces(hub);
  return (
    <>
      {(!allowed || allowed.length > 0) && <p>{t('Only permitted namespaces are included.')}</p>}
      {rows
        .filter(r => r.selector)
        .map((r, i) => {
          const matched = expandBindings([r], ns.items, allowed).map(x => x.scope);
          return (
            <p key={i}>
              {r.scope} · {matched.length} · {matched.join(', ') || t('No matching namespaces')}
            </p>
          );
        })}
    </>
  );
}
function RoleCheck({
  cluster,
  scope,
  reference,
}: {
  cluster: string;
  scope: string;
  reference: string;
}) {
  const { t } = useTranslation();
  const [kind, name] = reference.split('/');
  const type = kind === 'ClusterRole' ? K8s.ResourceClasses.ClusterRole : K8s.ResourceClasses.Role;
  const [role, error] = type.useGet(name, kind === 'ClusterRole' ? undefined : scope, { cluster });
  return (
    <p>
      {scope} · {reference} ·{' '}
      {error?.status === 404
        ? t('Missing')
        : error
        ? t('Unknown')
        : role
        ? t('Found')
        : t('Loading…')}
    </p>
  );
}
