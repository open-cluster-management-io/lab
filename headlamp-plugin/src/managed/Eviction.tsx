import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import { durationMs } from '../common/duration';
import { hubListError, isResourceListLoading, ResourceErrorNotice } from '../common/ResourceState';
import { useNow } from '../common/useNow';
import { AppliedManifestWork, Klusterlet, ManifestWork } from '../resources';

export function evictionDeadline(start: string | undefined, grace: string, now: number) {
  const ms = durationMs(grace);
  if (ms === undefined) return { state: 'Unknown' } as const;
  if (ms >= 100 * 365 * 24 * 3600000) return { state: 'Eviction disabled' } as const;
  if (!start) return;
  const deadline = Date.parse(start) + ms;
  if (!Number.isFinite(new Date(deadline).getTime())) return { state: 'Unknown' } as const;
  return {
    state: now >= deadline ? 'Grace period elapsed' : 'Eviction due',
    date: new Date(deadline).toISOString(),
  } as const;
}

export function Eviction({ item }: { item: AppliedManifestWork }) {
  const { t } = useTranslation();
  const id = item.jsonData.spec?.agentID;
  const start = item.jsonData.status?.evictionStartTime;
  const clusters = [...new Set([item.cluster, ...K8s.useSelectedClusters()])];
  const agents = Klusterlet.useList({ clusters: id ? clusters : [] });
  const matched = (agents.items ?? []).filter(
    a =>
      id &&
      a.metadata.uid === id &&
      !hubListError(agents, a.cluster) &&
      !a.metadata.deletionTimestamp
  );
  const grace = (a: Klusterlet) =>
    a.jsonData.spec?.workConfiguration?.appliedManifestWorkEvictionGracePeriod ?? '1h';
  const conflict = new Set(matched.map(a => durationMs(grace(a)) ?? grace(a))).size > 1;
  const now = useNow(!!start && !!matched.length);
  const deadline =
    !conflict && matched.length > 0 && evictionDeadline(start, grace(matched[0]), now);
  return (
    <>
      <p>Agent ID · {id || t('Unknown')}</p>
      {matched.map(a => (
        <p key={a.cluster}>
          {a.cluster} / {a.metadata.name} · {t('Eviction grace period')} · {grace(a)}
        </p>
      ))}
      {conflict && (
        <Alert severity="warning">
          {t('Connections report different eviction grace periods.')}
        </Alert>
      )}
      {agents.error ? (
        <ResourceErrorNotice error={agents.error} resource="Klusterlet" />
      ) : (
        !matched.length && (
          <p>
            {!id
              ? t('Agent ID missing')
              : isResourceListLoading(agents)
              ? t('Loading…')
              : t('No matching Klusterlet UID. For a hosted agent, select its hosting connection.')}
          </p>
        )
      )}
      {start && (
        <Alert severity="warning">
          {t('Eviction started')} · {start}
        </Alert>
      )}
      {deadline && (
        <p>
          {t(deadline.state)} {deadline.date}
        </p>
      )}
    </>
  );
}

export function SourceWork({
  cluster,
  namespace,
  name,
  evicting,
}: {
  cluster: string;
  namespace: string;
  name: string;
  evicting: boolean;
}) {
  const { t } = useTranslation();
  const [work, error] = ManifestWork.useGet(name, namespace, { cluster });
  if (error?.status === 404)
    return (
      <Alert severity="warning">
        {t('The source ManifestWork was not found on the hub.')} · {cluster}/{namespace}/{name}
      </Alert>
    );
  if (error) return <ResourceErrorNotice error={error} resource="ManifestWork" />;
  if (!work) return <p>{t('Loading…')}</p>;
  return (
    <>
      <Link
        routeName="ocm-manifestwork-detail"
        activeCluster={cluster}
        params={{ cluster, namespace, name }}
      >
        {cluster} / {namespace} / {name}
      </Link>
      {work.metadata.deletionTimestamp ? (
        <p>{t('Deleting')}</p>
      ) : (
        evicting && <p>{t('The source exists. Check whether the agent has cleared eviction.')}</p>
      )}
    </>
  );
}
