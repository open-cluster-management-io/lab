import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import { list } from '../map/resources';
import { readableItems, ResourceErrorNotice, scopedList } from './ResourceState';

export function DeploymentReport({
  cluster,
  namespace,
  name,
  inspect,
}: {
  cluster: string;
  namespace: string;
  name: string;
  inspect?: (data: Record<string, any>) => string;
}) {
  const { t } = useTranslation();
  const { Deployment, ReplicaSet, Pod } = K8s.ResourceClasses;
  const [dep, error] = Deployment.useGet(name, namespace, { cluster });
  const scope = { clusters: dep && !error ? [cluster] : [], namespace };
  const replicas = scopedList(ReplicaSet.useList(scope), cluster);
  const pods = scopedList(Pod.useList(scope), cluster);
  if (error) return <ResourceErrorNotice resource="Deployment" error={error} />;
  if (!dep) return <>{t('Loading…')}</>;
  const ids = new Set(
    readableItems(replicas)
      .filter(r =>
        r.metadata.ownerReferences?.some(o => o.controller && o.uid === dep.metadata.uid)
      )
      .map(r => r.metadata.uid)
  );
  const children = readableItems(pods).filter(p =>
    p.metadata.ownerReferences?.some(o => o.controller && ids.has(o.uid))
  );
  return (
    <div>
      {cluster} ·{' '}
      <Link kubeObject={dep}>
        {namespace}/{name}
      </Link>{' '}
      · Ready {dep.jsonData.status?.readyReplicas ?? 0}/{dep.jsonData.spec?.replicas ?? 1}
      {replicas.error && <ResourceErrorNotice resource="ReplicaSet" error={replicas.error} />}
      {pods.error && <ResourceErrorNotice resource="Pod" error={pods.error} />}
      {children.map(p => (
        <div key={p.metadata.uid}>
          <Link kubeObject={p}>{p.metadata.name}</Link> · {inspect?.(p.jsonData)}
          {list(p.jsonData.status?.containerStatuses).map(c => (
            <div key={c.name}>
              {c.image} · {c.ready ? t('Ready') : t('Not ready')} · {t('Restarts')} {c.restartCount}{' '}
              {c.state?.waiting?.reason || c.lastState?.terminated?.reason}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
