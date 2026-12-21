import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { useHeadlampClustersForSpoke } from '../clusters/headlampClustersForSpoke';
import { DeploymentReport } from '../common/DeploymentReport';
import { ResourceErrorNotice, scopedList } from '../common/ResourceState';
import { list } from '../map/resources';
import { ManagedClusterAddOn } from '../resources';
import { addOnAgentCluster } from './Health';
import { useHostingWorks } from './Hosting';

type Data = Record<string, any>;
export function imageOverride(image: string, registries: Data[]) {
  let result = image;
  for (const r of registries) {
    const source = String(r.source || '').replace(/\/$/, '');
    const mirror = String(r.mirror || '').replace(/\/$/, '');
    if (!image.startsWith(source)) continue;
    const next = source
      ? mirror + image.slice(source.length)
      : [mirror, image.split('/').at(-1)].filter(Boolean).join('/');
    if (next !== image) result = next;
  }
  return result;
}
function Nodes({ cluster, placement }: { cluster: string; placement: Data }) {
  const { t } = useTranslation();
  const nodes = scopedList(K8s.ResourceClasses.Node.useList({ clusters: [cluster] }));
  if (nodes.error) return <ResourceErrorNotice resource="Node" error={nodes.error} />;
  if (!nodes.items) return <>{t('Loading…')}</>;
  const eligible = nodes.items.filter(
    n =>
      !n.jsonData.spec?.unschedulable &&
      !n.metadata.deletionTimestamp &&
      Object.entries(placement.nodeSelector ?? {}).every(
        ([k, v]) => n.metadata.labels?.[k] === v
      ) &&
      list(n.jsonData.spec?.taints).every(
        taint =>
          taint.effect === 'PreferNoSchedule' ||
          list(placement.tolerations).some(
            r =>
              (!r.effect || taint.effect === r.effect) &&
              (r.operator === 'Exists'
                ? !r.key || r.key === taint.key
                : r.key === taint.key && (r.value ?? '') === (taint.value ?? ''))
          )
      )
  );
  return (
    <p>
      {t('Node selector and taint matches')} · {eligible.length}/{nodes.items.length} ·{' '}
      {eligible.map(n => n.metadata.name).join(', ')}{' '}
      {placement.affinity && t('Affinity requires scheduler evaluation')}
    </p>
  );
}
export function InstallationChecks({
  item,
  spec,
  currentRegistries,
}: {
  item: ManagedClusterAddOn;
  spec: Data;
  currentRegistries: unknown;
}) {
  const { t } = useTranslation();
  const host = addOnAgentCluster(item);
  // A generated Work can already contain the old mirror. Its original image is not recoverable.
  const hasMirror = list(currentRegistries).length > 0;
  const connections = useHeadlampClustersForSpoke(item.cluster, host);
  const works = useHostingWorks(item, host);
  const deps = (works.items ?? []).flatMap(w =>
    list(w.jsonData.spec?.workload?.manifests).filter(
      m => m.kind === 'Deployment' && m.apiVersion === 'apps/v1' && m.metadata?.namespace
    )
  );
  return (
    <>
      {works.error && <ResourceErrorNotice resource="ManifestWork" error={works.error} />}
      {!connections.length && t('No verified spoke connection.')}
      {connections.map(c => (
        <div key={c.name}>
          <strong>{c.name}</strong>
          {spec.nodePlacement && <Nodes cluster={c.name} placement={spec.nodePlacement} />}
          {deps.map((m, i) => (
            <div key={i}>
              {list(m.spec?.template?.spec?.containers).map(r => (
                <p key={r.name}>
                  Work · {r.image}
                  {hasMirror
                    ? ' · ' + t('The original image before registry overrides is unknown.')
                    : list(spec.registries).length > 0 &&
                      ' → ' + imageOverride(r.image || '', list(spec.registries))}
                </p>
              ))}
              <DeploymentReport
                cluster={c.name}
                namespace={m.metadata.namespace}
                name={m.metadata.name}
              />
            </div>
          ))}
        </div>
      ))}
    </>
  );
}
