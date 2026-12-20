import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Alert, MenuItem, TextField } from '@mui/material';
import { useState } from 'react';
import { ReviewAction } from '../common/ReviewAction';
import {
  createRequest,
  deleteRequest,
  matchesReviewedSpec,
  moveClusterRequest,
} from '../common/writes';
import { clusterSetLabel, clusterSetSelectorType } from '../map/resources';
import { ClusterImpact } from '../placements/ClusterImpact';
import { ManagedCluster, ManagedClusterSet, ManagedClusterSetBinding } from '../resources';

export function BindSet({ set }: { set: ManagedClusterSet }) {
  const { t } = useTranslation();
  const [namespace, setNamespace] = useState('');
  const name = set.metadata.name;
  return (
    <ReviewAction
      title={t('Bind namespace')}
      disabled={!!set.metadata.deletionTimestamp}
      review={() => {
        if (!namespace) throw new Error(t('Enter a namespace.'));
        return {
          hub: set.cluster,
          target: ['ManagedClusterSetBinding', namespace, name].join('/'),
          details: (
            <>
              <Alert severity="warning">
                {t('Placements in this namespace can select members of this set.')}
              </Alert>
              <ClusterImpact hub={set.cluster} change={{ binding: name, namespace, bind: true }} />
            </>
          ),
          guard: () => matchesReviewedSpec(set),
          buildRequest: () =>
            createRequest(ManagedClusterSetBinding, set.cluster, namespace, name, {
              clusterSet: name,
            }),
        };
      }}
    >
      <TextField
        required
        label={t('Namespace')}
        value={namespace}
        onChange={e => setNamespace(e.target.value.trim())}
      />
    </ReviewAction>
  );
}

export function UnbindSet({ binding }: { binding: ManagedClusterSetBinding }) {
  const { t } = useTranslation();
  return (
    <ReviewAction
      title={t('Unbind')}
      destructive
      disabled={
        !!binding.metadata.deletionTimestamp ||
        binding.metadata.ownerReferences?.some(ref => ref.controller)
      }
      review={() => ({
        hub: binding.cluster,
        target: [
          'ManagedClusterSetBinding',
          binding.metadata.namespace,
          binding.metadata.name,
        ].join('/'),
        details: (
          <>
            <Alert severity="warning">
              {t('Removing the binding may withdraw policies and workloads from member clusters.')}
            </Alert>
            <ClusterImpact
              hub={binding.cluster}
              change={{
                binding: binding.metadata.name,
                namespace: binding.metadata.namespace,
                bind: false,
              }}
            />
          </>
        ),
        buildRequest: () => deleteRequest(binding),
      })}
    />
  );
}

export function ChangeMembership({
  cluster,
  sets,
  unavailable,
}: {
  cluster: ManagedCluster;
  sets: ManagedClusterSet[];
  unavailable?: boolean;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const current = cluster.metadata.labels?.[clusterSetLabel];
  const choices = sets.filter(
    s =>
      s.cluster === cluster.cluster &&
      s.metadata.name !== current &&
      !s.metadata.deletionTimestamp &&
      clusterSetSelectorType(s.jsonData) === 'ExclusiveClusterSetLabel'
  );
  return (
    <ReviewAction
      title={t('Change cluster set')}
      unavailable={unavailable}
      disabled={!choices.length || !!cluster.metadata.deletionTimestamp}
      review={() => {
        const set = choices.find(s => s.metadata.name === name);
        if (!set) throw new Error(t('Choose a cluster set.'));
        return {
          hub: cluster.cluster,
          target: 'ManagedCluster/' + cluster.metadata.name,
          details: (
            <>
              <div>
                {current || '-'} → {name}
              </div>
              <Alert severity="warning">
                {t(
                  'Changing the exclusive set can add or withdraw workloads and policies. Label selectors still apply.'
                )}
              </Alert>
              <ClusterImpact
                hub={cluster.cluster}
                change={{
                  member: cluster.metadata.name,
                  labels: { ...cluster.metadata.labels, [clusterSetLabel]: name },
                }}
              />
            </>
          ),
          guard: () => matchesReviewedSpec(set),
          buildRequest: () => moveClusterRequest(cluster, name),
        };
      }}
    >
      <TextField
        select
        label={t('Cluster Set')}
        value={name}
        onChange={e => setName(e.target.value)}
      >
        {choices.map(s => (
          <MenuItem key={s.metadata.name} value={s.metadata.name}>
            {s.metadata.name}
          </MenuItem>
        ))}
      </TextField>
    </ReviewAction>
  );
}
