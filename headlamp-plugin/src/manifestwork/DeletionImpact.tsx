import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import { Expandable } from '../common/Expandable';
import {
  isResourceListLoading,
  readableItems,
  ResourceErrorNotice,
  scopedList,
} from '../common/ResourceState';
import { WorkTrace } from '../managed/Trace';
import { replicaSetOf, workPlacementLabel } from '../manifestworkreplicaset/owner';
import { apiGroup, list } from '../map/resources';
import { Manifest, ManifestWork } from '../resources';
import { manifestAddress, readOnlyManifest } from './address';
import { workState } from './status';

interface Removal {
  namespace: string;
  owners: string[];
  placements?: string[];
  clusters?: string[];
}

export function removalStatus(work: ManifestWork, removal: Removal) {
  const parent = replicaSetOf(work);
  if (
    !parent ||
    parent.namespace !== removal.namespace ||
    !removal.owners.includes(parent.name) ||
    (removal.clusters && !removal.clusters.includes(work.metadata.namespace))
  )
    return 'other';
  if (!removal.placements) return 'removed';
  const placement = work.metadata.labels?.[workPlacementLabel];
  if (!placement) return 'unknown';
  return removal.placements.includes(placement) ? 'removed' : 'other';
}

function identity(m: Manifest) {
  return [apiGroup(m.apiVersion), m.kind, m.metadata?.namespace, m.metadata?.name].join('/');
}

function retention(work: ManifestWork, m: Manifest) {
  const option = work.jsonData.spec?.deleteOption;
  if (
    option?.propagationPolicy &&
    !['Foreground', 'Orphan', 'SelectivelyOrphan'].includes(option.propagationPolicy)
  )
    return 'Unknown';
  if (option?.propagationPolicy === 'Orphan') return 'Retained by policy';
  const readOnly = readOnlyManifest(m, work.jsonData.spec, work.jsonData.status);
  if (readOnly === undefined) return 'Unknown';
  if (readOnly) return 'Read-only resource';
  if (option?.propagationPolicy !== 'SelectivelyOrphan') return;
  const { matches, plural } = manifestAddress(work.jsonData.status, m);
  const rules = list(option.selectivelyOrphans?.orphaningRules).filter(matches);
  if (!rules.length) return;
  if (!plural) return 'Unknown';
  if (rules.some(r => r.resource === plural)) return 'Retained by policy';
}

export function deletionImpact(work: ManifestWork, others: ManifestWork[]) {
  const shared = new Map<string, ManifestWork[]>();
  for (const other of others) {
    if (
      other.cluster !== work.cluster ||
      other.metadata.namespace !== work.metadata.namespace ||
      other.metadata.deletionTimestamp ||
      other.metadata.name === work.metadata.name
    )
      continue;
    for (const m of other.manifests ?? []) {
      if (retention(other, m)) continue;
      const key = identity(m);
      shared.set(key, [...(shared.get(key) ?? []), other]);
    }
  }
  return (work.manifests ?? []).map(m => {
    const keep = retention(work, m);
    const owners = shared.get(identity(m)) ?? [];
    return {
      name: [m.kind, m.metadata?.namespace, m.metadata?.name].filter(Boolean).join('/'),
      owners,
      state: keep ?? (owners.length ? 'Also declared by' : 'May be deleted'),
    };
  });
}

type Props = { work: ManifestWork } | { hub: string; removal: Removal };
export function DeletionImpact(props: Props) {
  const { t } = useTranslation();
  const single = 'work' in props ? props.work : undefined;
  const hub = 'hub' in props ? props.hub : props.work.cluster;
  const namespace = 'removal' in props ? props.removal.clusters : props.work.metadata.namespace;
  const result = scopedList(ManifestWork.useList({ clusters: [hub], namespace }), hub);
  if (result.error?.interrupted)
    return <ResourceErrorNotice resource="ManifestWork" error={result.error} />;
  const works = readableItems(result);
  const status = (w: ManifestWork) =>
    'removal' in props
      ? removalStatus(w, props.removal)
      : w.metadata.name === props.work.metadata.name
      ? 'removed'
      : 'other';
  const affected = single ? [single] : works.filter(w => status(w) === 'removed');
  const uncertain = works.filter(w => status(w) === 'unknown');
  const others = works.filter(w => status(w) === 'other');
  if (!result.error && isResourceListLoading(result)) return <p>{t('Loading…')}</p>;
  const wholeSet = 'removal' in props && !props.removal.placements;
  if (!wholeSet && !affected.length && !uncertain.length && !result.error) return null;
  return (
    <Alert severity="warning">
      {!!K8s.cluster.getAllowedNamespaces(hub).length && (
        <p>{t('Only works in permitted namespaces are visible.')}</p>
      )}
      {wholeSet && !result.error && !affected.length && (
        <p>{t('No visible works remain for this replica set.')}</p>
      )}
      {result.error && <ResourceErrorNotice resource="ManifestWork" error={result.error} />}
      {!!uncertain.length && (
        <p>
          {t('Work placement unknown')} ·{' '}
          {uncertain.map(w => w.metadata.namespace + '/' + w.metadata.name).join(', ')}
        </p>
      )}
      {!!affected.length && (
        <p>
          {t(
            'Other declarations do not confirm live ownership. Verify the owner UID on the spoke before deletion.'
          )}
        </p>
      )}
      {!!affected.length && <strong>{t('Work deletion candidates')}</strong>}
      {affected.map(w => (
        <div key={w.metadata.uid}>
          <Link kubeObject={w}>
            {w.metadata.namespace}/{w.metadata.name}
          </Link>{' '}
          · {w.jsonData.spec?.deleteOption?.propagationPolicy || 'Foreground'}
          {w.metadata.deletionTimestamp &&
            ' · ' + t('Deleting') + ' ' + (w.metadata.finalizers ?? []).join(', ')}
          <ul>
            {deletionImpact(w, others).map((m, i) => (
              <li key={i}>
                {m.name} · {t(m.state)}
                {m.owners.map(other => (
                  <Expandable
                    key={other.metadata.name}
                    title={other.metadata.name + ' · ' + t(workState(other.jsonData))}
                  >
                    <WorkTrace item={other} />
                  </Expandable>
                ))}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </Alert>
  );
}
