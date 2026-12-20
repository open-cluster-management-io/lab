import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SectionBox, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import { Alert } from '@mui/material';
import { useEffect, useState } from 'react';
import {
  ClusterDiscoveryOrigin,
  clusterLabel,
  isClusterProfileOrigin,
  isOCMManagedProfile,
} from '../clusters/clusterProfile';
import { useHeadlampClustersForSpoke } from '../clusters/headlampClustersForSpoke';
import { connectionAllowsNamespace } from '../common/connectionNamespaces';
import { Expandable } from '../common/Expandable';
import { LiveResource } from '../common/LiveResource';
import {
  readableItems,
  ResourceErrorNotice,
  ResourceListState,
  scopedList,
} from '../common/ResourceState';
import { hasResource } from '../helpers';
import { apiGroup } from '../map/resources';
import { AppliedManifestWork, ArgoRollout, ClusterProfile, ManifestWork } from '../resources';
import { Drift } from './Drift';
import { Eviction, SourceWork } from './Eviction';
import { serverHash } from './serverHash';
import { DeliveryHistory, HistoryStep, Timeline } from './Timeline';
import {
  appliedIdentity,
  workloadParent,
  WorkloadPath,
  workloadPath,
  workOwner,
} from './workloads';

function useHubHash(hub: string) {
  const server = K8s.useClustersConf()?.[hub]?.server;
  const [result, setResult] = useState<{ server: string; hash: string }>();
  useEffect(() => {
    let active = true;
    if (server && globalThis.crypto?.subtle)
      serverHash(server)
        .then(hash => {
          if (active) setResult({ server, hash });
        })
        .catch(() => {
          if (active) setResult(undefined);
        });
    return () => {
      active = false;
    };
  }, [server]);
  return server && result?.server === server ? result.hash : undefined;
}

export function WorkTrace({ item }: { item: ManifestWork }) {
  return (
    <DeliveryHistory work={item}>
      <SpokeTrace item={item} />
    </DeliveryHistory>
  );
}

function SpokeTrace({ item }: { item: ManifestWork }) {
  const { t } = useTranslation();
  const connections = useHeadlampClustersForSpoke(item.cluster, item.metadata.namespace);
  const hash = useHubHash(item.cluster);
  if (!connections.length) return <p>{t('No verified spoke connection.')}</p>;
  if (!hash) return <p>{t('Originating hub could not be verified from spec.hubHash')}</p>;
  return (
    <>
      {connections.map(c => (
        <div key={c.name}>
          <h4>{c.name}</h4>
          <AppliedMatches
            work={item}
            cluster={c.name}
            filter={w =>
              w.hubHash === hash && w.jsonData.spec?.manifestWorkName === item.metadata.name
            }
          />
        </div>
      ))}
    </>
  );
}
function AppliedMatches({
  work,
  cluster,
  filter,
}: {
  cluster: string;
  work?: ManifestWork;
  filter: (w: AppliedManifestWork) => boolean | 'candidate';
}) {
  const { t } = useTranslation();
  const result = AppliedManifestWork.useList({ clusters: [cluster] });
  return (
    <ResourceListState
      result={{
        ...result,
        items: result.items
          ? readableItems(result).filter(w => w.cluster === cluster && filter(w))
          : null,
      }}
      resource="AppliedManifestWork"
      empty={t('No matching AppliedManifestWork.')}
    >
      {rows =>
        rows.map(w => (
          <div key={w.metadata.uid}>
            <Link
              routeName="ocm-appliedmanifestwork-detail"
              activeCluster={cluster}
              params={{ cluster, name: w.metadata.name }}
            >
              {w.metadata.name}
            </Link>{' '}
            {filter(w) === 'candidate' && <strong> · {t('Address match only')} </strong>}·{' '}
            {w.appliedResources.length} {w.jsonData.status?.evictionStartTime}
            {work && (
              <HistoryStep item={w}>
                <Timeline />
                {w.appliedResources.map((address, i) => {
                  const path = workloadPath(address);
                  const pod = !address.group && address.resource === 'pods';
                  if (!address.namespace || !address.name || (!pod && !path)) return null;
                  return (
                    <Expandable
                      key={i}
                      title={
                        [path?.kind || 'Pod', address.namespace, address.name].join('/') +
                        ' · ' +
                        t('Delivery timeline')
                      }
                    >
                      <WorkloadTree work={w} address={address} path={path} timeline />
                    </Expandable>
                  );
                })}
                <Expandable title={t('Compare live resources')}>
                  <Drift work={work} applied={w} />
                </Expandable>
              </HistoryStep>
            )}
          </div>
        ))
      }
    </ResourceListState>
  );
}

function HubWork({ origin, item }: { origin: ClusterDiscoveryOrigin; item: AppliedManifestWork }) {
  const { t } = useTranslation();
  const { cluster, resource } = origin;
  const hash = useHubHash(cluster);
  const [profile, error] = ClusterProfile.useGet(resource.name, resource.namespace, { cluster });
  const labels = profile?.metadata.labels;
  const namespace = labels?.[clusterLabel];
  const name = item.jsonData.spec?.manifestWorkName;
  if (error) return <ResourceErrorNotice resource="ClusterProfile" error={error} />;
  if (
    !profile ||
    !hash ||
    !name ||
    !namespace ||
    !isOCMManagedProfile(labels) ||
    profile.metadata.uid !== resource.uid ||
    profile.cluster !== cluster
  )
    return <p>{t('Originating hub could not be verified from spec.hubHash')}</p>;
  if (!connectionAllowsNamespace(cluster, namespace))
    return <p>{t('Outside allowed namespaces')}</p>;
  if (hash !== item.hubHash)
    return (
      <Alert severity="info">
        {t('Hub hash differs. The agent may use a different endpoint or have changed hubs.')}
      </Alert>
    );
  return (
    <SourceWork
      cluster={cluster}
      namespace={namespace}
      name={name}
      evicting={!!item.jsonData.status?.evictionStartTime}
    />
  );
}

export function AppliedDetails({ item }: { item: AppliedManifestWork }) {
  const { t } = useTranslation();
  const origin = K8s.useClustersConf()?.[item.cluster]?.meta_data?.discoveryOrigin;
  return (
    <>
      <Eviction item={item} />
      <h4>ManifestWork</h4>
      {isClusterProfileOrigin(origin, origin?.cluster) ? (
        <HubWork item={item} origin={origin} />
      ) : (
        t('No verified hub connection.')
      )}
      <SimpleTable
        data={item.appliedResources}
        columns={[
          {
            label: t('Reported resource'),
            getter: r => <LiveResource cluster={item.cluster} address={r} />,
          },
          { label: t('API Version'), getter: r => [r.group, r.version].filter(Boolean).join('/') },
          {
            label: t('Workloads'),
            getter: r => {
              const path = workloadPath(r);
              if (!path || !r.namespace || !r.name) return '-';
              return (
                <Expandable title={path.child === 'Pod' ? 'Pods' : path.child + 's / Pods'}>
                  <WorkloadTree work={item} address={r} path={path} />
                </Expandable>
              );
            },
          },
        ]}
      />
    </>
  );
}

export function ownedBy(child: KubeObject, parent: KubeObject) {
  return (
    !!parent.metadata.uid &&
    parent.cluster === child.cluster &&
    child.metadata.namespace === parent.metadata.namespace &&
    child.metadata.ownerReferences?.some(
      o =>
        o.controller &&
        o.uid === parent.metadata.uid &&
        o.kind === parent.kind &&
        apiGroup(o.apiVersion) === apiGroup(parent.jsonData.apiVersion)
    )
  );
}
interface WorkloadProps {
  work: AppliedManifestWork;
  address: AppliedManifestWork['appliedResources'][number];
  path?: WorkloadPath;
  timeline?: boolean;
}
function WorkloadTree(props: WorkloadProps) {
  const { t } = useTranslation();
  if (!connectionAllowsNamespace(props.work.cluster, props.address.namespace))
    return <>{t('Outside allowed namespaces')}</>;
  return <LiveWorkload {...props} />;
}

function workloadType(kind: WorkloadPath['kind'] | 'Pod') {
  return kind === 'Rollout' ? ArgoRollout : K8s.ResourceClasses[kind];
}
function LiveWorkload({ work, address, path, timeline }: WorkloadProps) {
  const { t } = useTranslation();
  const type = workloadType(path?.kind ?? 'Pod');
  const [item, error] = type.useGet<KubeObject>(address.name, address.namespace, {
    cluster: work.cluster,
  });
  if (error) return <ResourceErrorNotice resource={path?.kind ?? 'Pod'} error={error} />;
  if (
    !item ||
    item.cluster !== work.cluster ||
    item.metadata.namespace !== address.namespace ||
    item.metadata.name !== address.name
  )
    return <>{t('Loading…')}</>;
  const identity = appliedIdentity(address.uid, item.metadata, work.metadata.uid);
  if (identity === 'replaced') return <Alert severity="warning">{t('Resource UID changed')}</Alert>;
  if (identity === 'candidate') return <Alert severity="info">{t('Address match only')}</Alert>;
  if (!path) return <Timeline items={[item]} />;
  if (path.child === 'Pod') return <WorkloadPods parents={[item]} timeline={timeline} />;
  return (
    <HistoryStep item={item}>
      <Controllers item={item} kind={path.child} timeline={timeline} />
    </HistoryStep>
  );
}

function Controllers({
  item,
  kind,
  timeline,
}: {
  item: KubeObject;
  kind: 'ReplicaSet' | 'Job';
  timeline?: boolean;
}) {
  const { t } = useTranslation();
  const scope = { clusters: [item.cluster], namespace: item.metadata.namespace };
  const result = scopedList(K8s.ResourceClasses[kind].useList<KubeObject>(scope), item.cluster);
  return (
    <ResourceListState
      resource={kind}
      result={{
        ...result,
        items: result.items ? readableItems(result).filter(c => ownedBy(c, item)) : null,
      }}
      empty={t('No matching children.')}
    >
      {parents => <WorkloadPods parents={parents} timeline={timeline} />}
    </ResourceListState>
  );
}

function WorkloadPods({ parents, timeline }: { parents: KubeObject[]; timeline?: boolean }) {
  const { t } = useTranslation();
  const item = parents[0];
  const scope = { clusters: [item.cluster], namespace: item.metadata.namespace };
  const pods = scopedList(K8s.ResourceClasses.Pod.useList(scope), item.cluster);
  const byOwner = new Map<string, KubeObject[]>();
  for (const pod of readableItems(pods)) {
    const uid = pod.metadata.ownerReferences?.find(o => o.controller)?.uid;
    if (!uid) continue;
    if (!byOwner.has(uid)) byOwner.set(uid, []);
    byOwner.get(uid).push(pod);
  }
  return (
    <>
      {pods.error && <ResourceErrorNotice resource="Pod" error={pods.error} />}
      {pods.items === null && !pods.error && <p>{t('Loading…')}</p>}
      <SimpleTable
        data={parents}
        columns={[
          {
            label: item.kind,
            getter: r => <Link kubeObject={r}>{r.metadata.name}</Link>,
          },
          {
            label: 'Pods',
            getter: r =>
              (byOwner.get(r.metadata.uid) ?? [])
                .filter(p => ownedBy(p, r))
                .map(p => (
                  <div key={p.metadata.uid}>
                    <Link kubeObject={p}>{p.metadata.name}</Link> · {p.jsonData.status?.phase}
                    {timeline && <Timeline items={[r, p]} />}
                  </div>
                )),
          },
        ]}
      />
    </>
  );
}

function Parent({
  child,
  type,
  name,
}: {
  child: KubeObject;
  type: ReturnType<typeof workloadType>;
  name: string;
}) {
  const { t } = useTranslation();
  const [item, error] = type.useGet<KubeObject>(name, child.metadata.namespace, {
    cluster: child.cluster,
  });
  if (error) return <ResourceErrorNotice resource={type.kind} error={error} />;
  if (!item || !ownedBy(child, item)) return <>{t('No matching owner.')}</>;
  return (
    <>
      <p>
        {item.kind} · <Link kubeObject={item}>{item.metadata.name}</Link>
      </p>
      <Upstream item={item} />
    </>
  );
}

function Upstream({ item }: { item: KubeObject }) {
  const refs = item.metadata.ownerReferences ?? [];
  const parent = refs.find(o => workloadParent(item.kind, o));
  const path = parent && workloadParent(item.kind, parent);
  const owners = refs.filter(workOwner);
  return (
    <>
      {path && <Parent child={item} type={workloadType(path.kind)} name={parent.name} />}
      {(!parent || !!owners.length) && (
        <AppliedMatches
          cluster={item.cluster}
          filter={w => {
            const owns = owners.some(o => o.uid && o.uid === w.metadata.uid);
            const ref = w.appliedResources.find(
              r =>
                (r.group || '') === apiGroup(item.jsonData.apiVersion) &&
                r.resource === item._class().apiName &&
                (r.namespace || '') === (item.metadata.namespace || '') &&
                r.name === item.metadata.name
            );
            if (!ref) return owns;
            const identity = appliedIdentity(ref.uid, item.metadata, w.metadata.uid);
            return identity === 'candidate' ? 'candidate' : identity === 'verified';
          }}
        />
      )}
    </>
  );
}

export function OriginSection({ item }: { item: KubeObject }) {
  const { t } = useTranslation();
  const origin = K8s.useClustersConf()?.[item.cluster]?.meta_data?.discoveryOrigin;
  const known =
    isClusterProfileOrigin(origin, origin?.cluster) ||
    item.metadata.ownerReferences?.some(workOwner);
  const [spoke, setSpoke] = useState<string>();
  useEffect(() => {
    if (known) return;
    let active = true;
    hasResource(item.cluster, AppliedManifestWork.apiVersion, AppliedManifestWork.apiName)
      .then(found => {
        if (active) setSpoke(found ? item.cluster : undefined);
      })
      .catch(() => {
        if (active) setSpoke(undefined);
      });
    return () => {
      active = false;
    };
  }, [known, item.cluster]);
  if (!known && spoke !== item.cluster) return null;
  return (
    <SectionBox title="OCM">
      <Expandable title={t('Trace to hub')}>
        <Upstream item={item} />
      </Expandable>
    </SectionBox>
  );
}
