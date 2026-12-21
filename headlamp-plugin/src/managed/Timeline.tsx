import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import { createContext, ReactNode, useContext } from 'react';
import { connectionAllowsNamespace } from '../common/connectionNamespaces';
import { elapsedTime } from '../common/duration';
import { Expandable } from '../common/Expandable';
import { readableItems, ResourceErrorNotice, scopedList } from '../common/ResourceState';
import { useNow } from '../common/useNow';
import { currentConditions, workCondition } from '../manifestwork/status';
import { replicaSetOf, workPlacementLabel } from '../manifestworkreplicaset/owner';
import { list, placementLabel } from '../map/resources';
import { useDecisionReports } from '../placements/reports';
import type { ManifestWork, PlacementDecision } from '../resources';
import { CoreEvent } from '../resources';

export function selectedShard(work: ManifestWork, decisions: PlacementDecision[]) {
  const owner = replicaSetOf(work);
  const placement = work.metadata.labels?.[workPlacementLabel];
  if (!owner || !placement) return;
  return decisions.find(
    d =>
      d.cluster === work.cluster &&
      d.metadata.namespace === owner.namespace &&
      d.metadata.labels?.[placementLabel] === placement &&
      d.decisions?.some(c => c.clusterName === work.metadata.namespace)
  );
}

function containerStatuses(status: KubeObject['jsonData']['status']) {
  return [...list(status?.initContainerStatuses), ...list(status?.containerStatuses)];
}

export function milestones(objects: KubeObject[]) {
  return objects
    .flatMap(item => {
      const { metadata, kind, cluster, jsonData } = item;
      const { status } = jsonData;
      const event = (time: string, action: string, detail?: string) => ({
        time,
        action,
        detail,
        cluster,
        resource: [kind, metadata.namespace, metadata.name].filter(Boolean).join('/'),
      });
      if (kind === 'Event')
        return [
          event(
            jsonData.lastTimestamp || jsonData.eventTime || metadata.creationTimestamp,
            'Warning',
            [jsonData.involvedObject?.name, jsonData.reason, jsonData.message]
              .filter(Boolean)
              .join(' · ')
          ),
        ].filter(r => Number.isFinite(Date.parse(r.time)));
      const rows = [event(metadata.creationTimestamp, 'Created')];
      if (metadata.deletionTimestamp)
        rows.push(
          event(
            metadata.deletionTimestamp,
            kind === 'Pod' ? 'Deletion deadline' : 'Deletion requested'
          )
        );
      const conditions =
        kind === 'ManifestWork' ? currentConditions(jsonData) : list(status?.conditions);
      for (const c of conditions)
        rows.push(
          event(
            c.lastTransitionTime,
            'Condition changed',
            [c.type + '=' + c.status, c.reason].filter(Boolean).join(' · ')
          )
        );
      if (kind === 'AppliedManifestWork')
        rows.push(event(status?.evictionStartTime, 'Eviction started'));
      if (kind === 'Pod') {
        rows.push(event(status?.startTime, 'Pod start'));
        for (const c of containerStatuses(status)) {
          for (const state of [c.lastState, c.state]) {
            rows.push(
              event(
                state?.running?.startedAt || state?.terminated?.startedAt,
                'Container started',
                c.name
              ),
              event(
                state?.terminated?.finishedAt,
                'Container finished',
                [c.name, state?.terminated?.reason].filter(Boolean).join(' · ')
              )
            );
          }
        }
      }
      return rows.filter(r => r.time && Number.isFinite(Date.parse(r.time)));
    })
    .sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

// Holds the clock, so that a tick does not re-render the whole timeline.
function LastStep({ steps }: { steps: ReturnType<typeof milestones> }) {
  const { t } = useTranslation();
  const now = useNow();
  const step = steps
    .filter(row => row.action !== 'Deletion deadline' || Date.parse(row.time) <= now)
    .at(-1);
  if (!step) return null;
  return (
    <p>
      {t('Last observed step')} · {step.resource} · {t(step.action)} · {step.detail} ·{' '}
      {elapsedTime(now - Date.parse(step.time))}
    </p>
  );
}

const History = createContext<KubeObject[]>([]);
export function Timeline({ items = [] }: { items?: KubeObject[] }) {
  const { t } = useTranslation();
  const history = useContext(History);
  const chain = [...history, ...items];
  const pod = [...chain].reverse().find(x => x.kind === 'Pod');
  const work = [...chain].reverse().find(x => x.kind === 'ManifestWork');
  const applied = work && workCondition(work.jsonData, 'Applied');
  const waiting = pod
    ? list(pod.jsonData.status?.conditions).find(
        c => c.type === 'PodScheduled' && c.status === 'False'
      ) || containerStatuses(pod.jsonData.status).find(c => c.state?.waiting)?.state.waiting
    : applied?.status === 'False'
    ? applied
    : undefined;
  return (
    <>
      <LastStep steps={milestones(chain)} />
      {waiting && (
        <p>
          {t('Waiting for')} · {pod ? 'Pod' : 'ManifestWork'} · {waiting.reason} · {waiting.message}
        </p>
      )}
      <TimelineTable objects={chain} />
      <Expandable title={t('Include warning events')}>
        <EventTimeline objects={chain} />
      </Expandable>
    </>
  );
}

function EventTimeline({ objects }: { objects: KubeObject[] }) {
  const member = objects.at(-1);
  if (!member) return <TimelineTable objects={objects} />;
  return <ObjectEvents objects={objects.slice(0, -1)} item={member} />;
}

function ObjectEvents({
  objects,
  item,
  events = [],
}: {
  objects: KubeObject[];
  item: KubeObject;
  events?: KubeObject[];
}) {
  const result = scopedList(
    CoreEvent.useList({
      clusters: [item.cluster],
      namespace: item.metadata.namespace,
      fieldSelector: 'involvedObject.uid=' + item.metadata.uid + ',type=Warning',
    }),
    item.cluster
  );
  const matches = readableItems(result).filter(
    e => e.jsonData.involvedObject?.uid === item.metadata.uid && e.jsonData.type === 'Warning'
  );
  const next = objects.at(-1);
  const combined = [item, ...matches, ...events];
  return (
    <>
      {result.error && <ResourceErrorNotice resource="Event" error={result.error} />}
      {next ? (
        <ObjectEvents objects={objects.slice(0, -1)} item={next} events={combined} />
      ) : (
        <TimelineTable objects={combined} />
      )}
    </>
  );
}

function TimelineTable({ objects }: { objects: KubeObject[] }) {
  const { t } = useTranslation();
  return (
    <SimpleTable
      data={milestones(objects)}
      emptyMessage={t('No observed timestamps.')}
      columns={[
        { label: t('Time'), getter: r => new Date(r.time).toISOString() },
        { label: t('Connection'), datum: 'cluster' },
        { label: t('Resource'), datum: 'resource' },
        { label: t('Event'), getter: r => [t(r.action), r.detail].filter(Boolean).join(' · ') },
      ]}
    />
  );
}

export function HistoryStep({ item, children }: { item: KubeObject; children: ReactNode }) {
  const history = useContext(History);
  return <History.Provider value={[...history, item]}>{children}</History.Provider>;
}

interface TraceProps {
  work: ManifestWork;
  children: ReactNode;
}
function DecisionHistory({ work, namespace, children }: TraceProps & { namespace: string }) {
  const { t } = useTranslation();
  const result = useDecisionReports(work.cluster, namespace);
  const shard = selectedShard(work, result.items ?? []);
  return (
    <>
      {result.error ? (
        <ResourceErrorNotice resource={result.resource} error={result.error} />
      ) : (
        !shard && <p>PlacementDecision · {result.isFetching ? t('Loading…') : t('Unknown')}</p>
      )}
      <History.Provider value={shard ? [shard] : []}>{children}</History.Provider>
    </>
  );
}

export function DeliveryHistory({ work, children }: TraceProps) {
  const { t } = useTranslation();
  const owner = replicaSetOf(work);
  const body = (
    <HistoryStep item={work}>
      <h4>{t('Delivery timeline')}</h4>
      <p>
        {t(
          'Times come from current objects. A decision creation time does not tell when a cluster was selected.'
        )}
      </p>
      <Timeline />
      {children}
    </HistoryStep>
  );
  if (!owner || !work.metadata.labels?.[workPlacementLabel]) return body;
  if (!connectionAllowsNamespace(work.cluster, owner.namespace))
    return (
      <>
        <p>PlacementDecision · {t('Outside allowed namespaces')}</p>
        {body}
      </>
    );
  return (
    <DecisionHistory work={work} namespace={owner.namespace}>
      {body}
    </DecisionHistory>
  );
}
