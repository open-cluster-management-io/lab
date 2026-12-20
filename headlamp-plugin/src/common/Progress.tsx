import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import { useState, useSyncExternalStore } from 'react';
import { Lifecycle } from '../addons/Lifecycle';
import { DeletionImpact } from '../manifestwork/DeletionImpact';
import { currentConditions, workState } from '../manifestwork/status';
import { WorkStateLabel } from '../manifestwork/WorkStateLabel';
import { createdByReplicaSet } from '../manifestworkreplicaset/owner';
import { Rollout } from '../manifestworkreplicaset/Rollout';
import { placementLabel } from '../map/resources';
import { completeReport } from '../placements/reports';
import * as resources from '../resources';
import { conditionSummary } from './conditionStatus';
import {
  isResourceListLoading,
  ResourceErrorNotice,
  ResourceListState,
  scopedList,
} from './ResourceState';
import type { HubRequest } from './writes';

export interface Receipt {
  hub: string;
  target?: HubRequest['target'];
  generation?: number;
  deleting: boolean;
}

// Keep only the last object reference per hub in memory. A removed row can unmount its confirmation dialog.
let latest = new Map<string, Receipt>();
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function receipt(
  write: HubRequest,
  response?: { metadata?: { uid?: string; generation?: number } }
): Receipt {
  const { hub, target } = write;
  const uid = target?.uid || response?.metadata?.uid;
  const change = {
    hub,
    target: target && uid ? { ...target, uid } : undefined,
    generation: response?.metadata?.generation,
    deleting: write.method === 'DELETE',
  };
  if (change.target) {
    latest = new Map(latest).set(change.hub, change);
    listeners.forEach(fn => fn());
  }
  return change;
}

export function RecentChange() {
  const changes = useSyncExternalStore(subscribe, () => latest);
  const clusters = K8s.useSelectedClusters();
  return (
    <>
      {clusters.map(
        h =>
          changes.has(h) && (
            <ChangeDialog key={h} change={changes.get(h)} showHub={clusters.length > 1} />
          )
      )}
    </>
  );
}
function ChangeDialog({ change, showHub }: { change: Receipt; showHub: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  const { kind, namespace, name } = change.target;
  const close = () => setOpen(false);
  return (
    <>
      <Button color="inherit" onClick={() => setOpen(true)}>
        {t('Latest OCM change')}
        {showHub && ' · ' + change.hub}
      </Button>
      <Dialog open={open} onClose={close} maxWidth="md" fullWidth>
        <DialogTitle>{[change.hub, kind, namespace, name].filter(Boolean).join(' / ')}</DialogTitle>
        <DialogContent dividers>{open && <Saved change={change} />}</DialogContent>
        <DialogActions>
          <Button onClick={close}>{t('Close')}</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}

function Distribution({ item }: { item: resources.ManifestWorkReplicaSet }) {
  const { t } = useTranslation();
  const result = scopedList(
    resources.ManifestWork.useList({ clusters: [item.cluster] }),
    item.cluster
  );
  if (result.error) return <ResourceErrorNotice resource="ManifestWork" error={result.error} />;
  if (isResourceListLoading(result)) return <p>{t('Loading…')}</p>;
  const works = result.items.filter(work =>
    createdByReplicaSet(work, item.metadata.namespace, item.metadata.name)
  );
  return <Rollout replicaSet={item} works={works} />;
}

function Selection({ item }: { item: KubeObject }) {
  const { t } = useTranslation();
  const result = scopedList(
    resources.PlacementDecision.useList({
      clusters: [item.cluster],
      namespace: item.metadata.namespace,
      labelSelector: placementLabel + '=' + item.metadata.name,
    }),
    item.cluster
  );
  if (result.error)
    return <ResourceErrorNotice resource="PlacementDecision" error={result.error} />;
  if (!result.items || !completeReport(item, result.items))
    return <p>{t('Waiting for placement decisions')}</p>;
  const names = result.items.flatMap(d => d.decisions.map(r => r.clusterName));
  return (
    <p>
      {t('Targets from current decisions')} · {names.join(', ') || t('No clusters selected.')}
    </p>
  );
}

function Installations({ item }: { item: KubeObject }) {
  const { t } = useTranslation();
  const result = scopedList(
    resources.ManagedClusterAddOn.useList({
      clusters: [item.cluster],
      fieldSelector: 'metadata.name=' + item.metadata.name,
    }),
    item.cluster
  );
  return (
    <ResourceListState
      result={result}
      resource="ManagedClusterAddOn"
      empty={t('No visible installations.')}
    >
      {rows =>
        rows.map(row => (
          <div key={row.metadata.uid}>
            {row.metadata.namespace}
            <Lifecycle item={row} />
          </div>
        ))
      }
    </ResourceListState>
  );
}

function WatchChange({ change, type }: { change: Receipt; type: typeof KubeObject }) {
  const { t } = useTranslation();
  const { target, hub, generation, deleting } = change;
  const [item, error] = type.useGet(target.name, target.namespace || undefined, { cluster: hub });
  const children = deleting && target.kind === 'ManifestWorkReplicaSet' && (
    <DeletionImpact hub={hub} removal={{ namespace: target.namespace, owners: [target.name] }} />
  );
  if (error) {
    if (deleting && error.status === 404)
      return (
        <>
          <Alert severity="success">{t('Deleted')}</Alert>
          {children}
        </>
      );
    return <ResourceErrorNotice resource={target.kind} error={error} />;
  }
  if (!item) return <p>{t('Loading…')}</p>;
  const meta = item.metadata;
  if (meta.uid !== target.uid || (!deleting && meta.generation > generation))
    return <Alert severity="warning">{t('The resource was replaced or updated again.')}</Alert>;
  if (deleting || meta.deletionTimestamp)
    return (
      <>
        <p>
          {t('Deleting')} · {meta.finalizers?.join(', ')}
        </p>
        {children}
      </>
    );
  if (meta.generation < generation) return <p>{t('Waiting for the saved generation.')}</p>;
  const { status } = item.jsonData;
  const conditions = currentConditions(item.jsonData);
  const reports = target.kind === 'Policy' ? status?.status : undefined;
  return (
    <>
      {target.kind === 'ManifestWork' && <WorkStateLabel state={workState(item.jsonData)} />}
      {conditions.length ? (
        <p>{conditionSummary(conditions)}</p>
      ) : (
        <p>{t('No conditions reported for this generation.')}</p>
      )}
      {target.kind === 'Placement' && <Selection item={item} />}
      {target.kind === 'ManifestWorkReplicaSet' && (
        <Distribution item={item as resources.ManifestWorkReplicaSet} />
      )}
      {target.kind === 'ManagedClusterAddOn' && (
        <Lifecycle item={item as resources.ManagedClusterAddOn} />
      )}
      {target.kind === 'ClusterManagementAddOn' && <Installations item={item} />}
      {!!reports?.length && (
        <div>
          {t('Last reported compliance by cluster')}
          {reports.map((r: { clustername: string; compliant?: string }) => (
            <p key={r.clustername}>
              {r.clustername} · {r.compliant || t('Unknown')}
            </p>
          ))}
        </div>
      )}
    </>
  );
}

export function Saved({ change }: { change: Receipt }) {
  const { t } = useTranslation();
  const type =
    change.target && (resources[change.target.kind as keyof typeof resources] as typeof KubeObject);
  return (
    <>
      <Alert severity="success">
        {t('Saved on the hub. Check the resource status for reconciliation.')}
      </Alert>
      {type && <WatchChange key={change.target.uid} type={type} change={change} />}
    </>
  );
}
