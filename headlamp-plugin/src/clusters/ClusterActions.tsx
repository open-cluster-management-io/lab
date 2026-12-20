import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import { Expandable } from '../common/Expandable';
import { CreateResource, DeleteResource, Draft, FieldsEditor } from '../common/ResourceActions';
import { isResourceListLoading, ResourceErrorNotice, scopedList } from '../common/ResourceState';
import { ReviewAction } from '../common/ReviewAction';
import { SpecEditor } from '../common/SpecEditor';
import { fieldsRequest, patchRequest } from '../common/writes';
import { clusterSetContains, clusterSetLabel, list } from '../map/resources';
import { ClusterImpact } from '../placements/ClusterImpact';
import { ManagedCluster, ManagedClusterSet, ManagedClusterSetBinding } from '../resources';
import { SpokeConnections } from './SpokeConnections';

export function ClusterActions({ item, disabled }: { item: ManagedCluster; disabled: boolean }) {
  const { t } = useTranslation();
  const labels = item.metadata.labels ?? {};
  const taints = item.jsonData.spec?.taints ?? [];
  const blocked = disabled || !!item.metadata.deletionTimestamp;
  return (
    <>
      <FieldsEditor
        title={t('Edit labels and taints')}
        initial={{ labels, taints }}
        disabled={blocked}
        review={draft => {
          if (
            Object.keys(draft).some(k => !['labels', 'taints'].includes(k)) ||
            !draft.labels ||
            typeof draft.labels !== 'object' ||
            Array.isArray(draft.labels) ||
            Object.values(draft.labels).some(v => typeof v !== 'string') ||
            !Array.isArray(draft.taints) ||
            draft.taints.some((r: Draft) => !r?.key || !r.effect)
          )
            throw new Error(t('Provide a labels mapping and a taints list.'));
          if (draft.labels[clusterSetLabel] !== labels[clusterSetLabel])
            throw new Error(t('Use the cluster set action to change membership.'));
          return {
            hub: item.cluster,
            target: 'ManagedCluster/' + item.metadata.name,
            details: (
              <>
                <Alert severity="warning">
                  {t(
                    'Changing labels or taints can change placements and remove distributed resources.'
                  )}
                </Alert>
                <ClusterImpact
                  hub={item.cluster}
                  change={{
                    member: item.metadata.name,
                    labels: draft.labels,
                    taints: draft.taints,
                  }}
                />
              </>
            ),
            buildRequest: () =>
              fieldsRequest(item, [
                { op: 'add', path: '/metadata/labels', value: draft.labels },
                { op: 'add', path: '/spec/taints', value: draft.taints },
              ]),
          };
        }}
      />
      {item.jsonData.spec?.hubAcceptsClient && (
        <ReviewAction
          title={t('Revoke acceptance')}
          destructive
          disabled={blocked}
          review={() => ({
            hub: item.cluster,
            target: 'ManagedCluster/' + item.metadata.name,
            details: (
              <Alert severity="error">
                {t(
                  'Revoking hub acceptance stops management and can interrupt distribution. The registration record remains. Use Review Registration to accept the cluster again.'
                )}
              </Alert>
            ),
            buildRequest: () => patchRequest(item, '/spec/hubAcceptsClient', false),
          })}
        />
      )}
    </>
  );
}

function Membership({
  hub,
  name,
  current,
  next,
}: {
  hub: string;
  name: string;
  current?: Draft;
  next?: Draft;
}) {
  const { t } = useTranslation();
  const clusters = [hub];
  const members = scopedList(ManagedCluster.useList({ clusters }));
  const bindings = scopedList(ManagedClusterSetBinding.useList({ clusters }), hub);
  const matches = (spec?: Draft) =>
    (members.items ?? []).filter(
      c => spec && clusterSetContains({ metadata: { name, uid: '' }, spec }, c.jsonData)
    );
  const namespaces = (spec?: Draft) =>
    list(spec?.managedNamespaces)
      .map(r => r.name)
      .filter(n => typeof n === 'string');
  const desired = namespaces(next);
  const previous = namespaces(current);
  const before = matches(current);
  const after = matches(next);
  const existing = new Set(before);
  const proposed = new Set(after);
  const added = after.filter(c => !existing.has(c));
  const removed = before.filter(c => !proposed.has(c));
  return (
    <>
      {members.error ? (
        <ResourceErrorNotice error={members.error} resource="ManagedCluster" />
      ) : isResourceListLoading(members) ? (
        t('Loading…')
      ) : (
        <>
          <p>
            {t('Managed Clusters')} · {before.length} → {after.length}
          </p>
          {added.length + removed.length > 0 && (
            <Alert severity="warning">
              +{added.length} {added.map(c => c.metadata.name).join(', ')} / −{removed.length}{' '}
              {removed.map(c => c.metadata.name).join(', ')}
            </Alert>
          )}
          {(previous.length > 0 || desired.length > 0) && (
            <p>
              {t('Managed namespaces on spokes')} · {previous.join(', ') || '-'} →{' '}
              {desired.join(', ') || '-'}
            </p>
          )}
          {after.map(c => {
            const reported = list(c.jsonData.status?.managedNamespaces)
              .filter(r => r.clusterSet === name)
              .map(r => r.name);
            const pending = desired.filter(n => !reported.includes(n));
            const stale = reported.filter(n => !desired.includes(n));
            return (
              <div key={c.metadata.name}>
                <Link kubeObject={c}>{c.metadata.name}</Link>
                {!!desired.length && (
                  <Expandable title={t('Check namespaces on the spoke')}>
                    <SpokeConnections hub={hub} member={c.metadata.name}>
                      {connection =>
                        desired.map(n => <NamespaceStatus key={n} name={n} cluster={connection} />)
                      }
                    </SpokeConnections>
                  </Expandable>
                )}
                {!!reported.length && (
                  <>
                    {' '}
                    · {t('Reported')} {reported.join(', ')}
                  </>
                )}
                {!!pending.length && (
                  <>
                    {' '}
                    · {t('Not yet reported')} {pending.join(', ')}
                  </>
                )}
                {!!stale.length && (
                  <>
                    {' '}
                    · {t('No longer requested')} {stale.join(', ')}
                  </>
                )}
              </div>
            );
          })}
        </>
      )}
      {current !== next && <ClusterImpact hub={hub} change={{ set: name, spec: next }} />}
      {bindings.error ? (
        <ResourceErrorNotice error={bindings.error} resource="ManagedClusterSetBinding" />
      ) : (
        <p>
          {t('Bound namespaces')} ·{' '}
          {isResourceListLoading(bindings)
            ? t('Loading…')
            : (bindings.items ?? [])
                .filter(b => b.metadata.name === name)
                .map(b => b.metadata.namespace)
                .join(', ') || '-'}
        </p>
      )}
    </>
  );
}
export function CreateSet() {
  return (
    <CreateResource
      type={ManagedClusterSet}
      initial={{ clusterSelector: { selectorType: 'ExclusiveClusterSetLabel' } }}
      preview={(hub, _, name, draft) => <Membership hub={hub} name={name} next={draft} />}
    />
  );
}
export function SetDetails({ item, disabled }: { item: ManagedClusterSet; disabled: boolean }) {
  const { t } = useTranslation();
  const name = item.metadata.name;
  const props = { hub: item.cluster, name, current: item.jsonData.spec ?? {} };
  return (
    <>
      {!['default', 'global'].includes(name) && (
        <>
          <SpecEditor
            item={item}
            disabled={disabled}
            preview={next => <Membership {...props} next={next} />}
          />
          <DeleteResource item={item} disabled={disabled}>
            <Alert severity="warning">
              {t('Removing this set can change placements in bound namespaces.')}
            </Alert>
            <Membership {...props} />
          </DeleteResource>
        </>
      )}
      <Membership {...props} next={props.current} />
    </>
  );
}

function NamespaceStatus({ name, cluster }: { name: string; cluster: string }) {
  const { t } = useTranslation();
  const [ns, error] = K8s.ResourceClasses.Namespace.useGet(name, undefined, { cluster });
  return (
    <p>
      {name} ·{' '}
      {error?.status === 404 ? (
        t('Missing')
      ) : error ? (
        <ResourceErrorNotice resource="Namespace" error={error} />
      ) : ns?.metadata.deletionTimestamp ? (
        t('Deleting')
      ) : ns ? (
        t('Found')
      ) : (
        t('Loading…')
      )}
    </p>
  );
}
