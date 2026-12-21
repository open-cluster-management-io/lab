import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { useMemo } from 'react';
import ManagedClusterLink from '../common/ManagedClusterLink';
import OCMResourceList from '../common/OCMResourceList';
import { scopedList } from '../common/ResourceState';
import { useConditionColumn } from '../common/StatusLabel';
import { useSelectedNamespaces } from '../common/useSelectedNamespaces';
import { useOCMPageClusters } from '../helpers';
import { createdByReplicaSet, replicaSetOf } from '../manifestworkreplicaset/owner';
import { Rollout } from '../manifestworkreplicaset/Rollout';
import { ManifestWork, ManifestWorkReplicaSet } from '../resources';
import { workCondition, workState } from './status';
import WorkSource, { workController } from './WorkSource';
import { WorkStateLabel } from './WorkStateLabel';

/**
 * Lists ManifestWorks: all of them, or only those a ManifestWorkReplicaSet created.
 */
export default function ManifestWorkList({ replicaSet }: { replicaSet?: ManifestWorkReplicaSet }) {
  const { t } = useTranslation();
  // Conditions reported for an earlier generation do not describe the current spec.
  const conditionColumn = useConditionColumn((work, type) => workCondition(work.jsonData, type));
  const clusters = useOCMPageClusters();
  const namespace = useSelectedNamespaces();
  const result = scopedList(
    ManifestWork.useList({
      clusters: replicaSet ? [replicaSet.cluster] : clusters,
      namespace: replicaSet ? undefined : namespace,
    }),
    replicaSet?.cluster
  );
  const ownerNamespace = replicaSet?.metadata.namespace;
  const ownerName = replicaSet?.metadata.name;
  const items = useMemo(
    () =>
      ownerName && result.items
        ? result.items.filter(work => createdByReplicaSet(work, ownerNamespace, ownerName))
        : result.items,
    [result.items, ownerNamespace, ownerName]
  );

  return (
    <>
      {replicaSet && items && !result.error && !result.isFetching && (
        <Rollout replicaSet={replicaSet} works={items} />
      )}
      <OCMResourceList<ManifestWork>
        id={replicaSet ? 'ocm-replicaset-manifestworks' : 'ocm-manifestworks'}
        title={t('ManifestWorks')}
        namespaced={!replicaSet}
        result={{ ...result, items }}
        resource={t('manifest works')}
        empty={replicaSet ? t('No manifest works created yet.') : t('No manifest works found.')}
        columns={[
          'name',
          'cluster',
          {
            label: t('Target Cluster'),
            getValue: w => w.metadata.namespace,
            render: w => <ManagedClusterLink hub={w.cluster} name={w.metadata.namespace} />,
          },
          ...(replicaSet
            ? []
            : [
                {
                  label: t('Source'),
                  getValue: (work: ManifestWork) => {
                    const owner = replicaSetOf(work);
                    return owner
                      ? 'ReplicaSet ' + owner.namespace + '/' + owner.name
                      : workController(work) ?? t('Manual');
                  },
                  render: (work: ManifestWork) => <WorkSource work={work} />,
                },
              ]),
          {
            label: t('Manifests'),
            getValue: (w: InstanceType<typeof ManifestWork>) => w.manifestCount.toString(),
          },
          {
            label: t('Status'),
            getValue: w => t(workState(w.jsonData)),
            render: w => <WorkStateLabel state={workState(w.jsonData)} />,
          },
          conditionColumn(t('Applied'), 'Applied', t('Applied'), t('Not Applied')),
          conditionColumn(t('Available'), 'Available', t('Available'), t('Unavailable')),
          'age',
        ]}
      />
    </>
  );
}
