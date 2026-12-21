import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Loader, ResourceTable, SectionBox } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Stack } from '@mui/material';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { filterScopedResource, useResourceRows } from '../common/OCMResourceList';
import {
  isResourceListLoading,
  ResourceError,
  ResourceErrorNotice,
  ResourceListResult,
  scopedList,
} from '../common/ResourceState';
import { useOCMPageConnections } from '../helpers';
import { Klusterlet } from '../resources';

type Pod = InstanceType<typeof K8s.ResourceClasses.Pod>;
type AgentPodResult = {
  pods?: ResourceListResult<Pod>;
  namespacePending?: boolean;
  namespaceError?: ResourceError;
};
type Report = (cluster: string, result?: AgentPodResult) => void;

const AgentPodSource = memo(function AgentPodSource({
  cluster,
  report,
}: {
  cluster: string;
  report: Report;
}) {
  const klusterlets = scopedList(Klusterlet.useList({ cluster }));
  const { items, error } = klusterlets;
  const namespaceFailed = error && (!items?.length || error.status === 401);
  const namespacePending = !namespaceFailed && isResourceListLoading(klusterlets);
  const namespaceError = error ?? undefined;
  const namespaces = useMemo(
    () =>
      items?.length
        ? [...new Set(items.map(klusterlet => klusterlet.agentNamespace))]
        : [Klusterlet.defaultAgentNamespace],
    [items]
  );

  useEffect(() => () => report(cluster), [cluster, report]);
  useEffect(() => {
    if (namespacePending || namespaceFailed) report(cluster, { namespacePending, namespaceError });
  }, [cluster, report, namespacePending, namespaceFailed, namespaceError]);

  if (namespacePending || namespaceFailed) return null;
  return (
    <AgentPodWatch
      cluster={cluster}
      namespaces={namespaces}
      namespaceError={namespaceError}
      report={report}
    />
  );
});

function AgentPodWatch({
  cluster,
  namespaces,
  namespaceError,
  report,
}: {
  cluster: string;
  namespaces: string[];
  namespaceError?: ResourceError;
  report: Report;
}) {
  const { items, error, isFetching } = scopedList(
    K8s.ResourceClasses.Pod.useList({
      cluster,
      namespace: namespaces,
    })
  );
  useEffect(
    () => report(cluster, { pods: { items, error, isFetching }, namespaceError }),
    [cluster, report, items, error, isFetching, namespaceError]
  );
  return null;
}

export default function AgentPods({ clusters }: { clusters: string[] }) {
  const { t } = useTranslation();
  const { label, clusterColumn } = useOCMPageConnections();
  const [results, setResults] = useState(() => new Map<string, AgentPodResult>());
  const report: Report = useCallback((cluster, result) => {
    setResults(current => {
      if (!result && !current.has(cluster)) return current;
      const next = new Map(current);
      if (result) next.set(cluster, result);
      else next.delete(cluster);
      return next;
    });
  }, []);
  const visible = clusters.map(cluster => ({ cluster, result: results.get(cluster) }));
  const pods = visible.flatMap(({ result }) =>
    result?.pods?.error?.status === 401 ? [] : result?.pods?.items ?? []
  );
  const podRows = useResourceRows(pods);
  const findingNamespace = visible.some(({ result }) => !result || result.namespacePending);
  const loadingPods = visible.some(({ result }) =>
    result?.pods && !result.pods.error ? isResourceListLoading(result.pods) : false
  );
  const notices = visible.flatMap(({ cluster, result }) => {
    if (!result) return [];
    const { namespaceError, pods } = result;
    const name = label(cluster);
    return [
      namespaceError && (
        <ResourceErrorNotice
          key={cluster + '/namespace'}
          error={namespaceError}
          resource={
            pods
              ? t('agent namespace information on {{cluster}}', { cluster: name })
              : t('the klusterlet on {{cluster}}', { cluster: name })
          }
          hasData={!!pods}
        />
      ),
      pods?.error && (
        <ResourceErrorNotice
          key={cluster + '/pods'}
          error={pods.error}
          resource={t('agent pods on {{cluster}}', { cluster: name })}
          hasData={!!pods.items?.length && pods.error.status !== 401}
        />
      ),
    ].filter(Boolean);
  });

  return (
    <>
      {clusters.map(cluster => (
        <AgentPodSource key={cluster} cluster={cluster} report={report} />
      ))}
      <SectionBox title={t('Agent Pods')}>
        <Stack spacing={1}>
          {notices}
          {pods.length > 0 && (
            <ResourceTable.default<typeof K8s.ResourceClasses.Pod>
              id="ocm-agent-pods"
              filterFunction={filterScopedResource}
              data={podRows}
              columns={[
                'name',
                'namespace',
                clusterColumn,
                { label: t('Status'), getValue: pod => pod.getDetailedStatus().reason },
                { label: t('Restarts'), getValue: pod => pod.getDetailedStatus().restarts },
                'age',
              ]}
            />
          )}
          {findingNamespace ? (
            <Loader title={t('Finding the agent namespace…')} />
          ) : loadingPods ? (
            <Loader title={t('Loading {{resource}}…', { resource: t('agent pods') })} />
          ) : !pods.length && !notices.length ? (
            <p>{t('No agent pods found.')}</p>
          ) : null}
        </Stack>
      </SectionBox>
    </>
  );
}
