import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Stack } from '@mui/material';
import { useMemo } from 'react';
import { customResourceNameColumn } from '../common/CustomResourceLink';
import { Expandable } from '../common/Expandable';
import OCMResourceList from '../common/OCMResourceList';
import {
  type HubListState,
  hubListState,
  ResourceErrorNotice,
  watchWarning,
} from '../common/ResourceState';
import { useConditionColumn } from '../common/StatusLabel';
import { useSelectedNamespaces } from '../common/useSelectedNamespaces';
import { identityKey } from '../common/writes';
import { getConditionStatus, useOCMPageClusters } from '../helpers';
import { clusterSetContains, clusterSetSelectorType, list } from '../map/resources';
import { ManagedCluster, ManagedClusterSet, ManagedClusterSetBinding } from '../resources';
import { CreateSet } from './ClusterActions';
import { BindSet, UnbindSet } from './SetActions';

/** Mounts the member links only once the panel is opened; a fleet can have thousands of them. */
function MemberList({ members, summary }: { members: ManagedCluster[]; summary: string }) {
  return (
    <Expandable title={summary}>
      <Stack>
        {members.map(member => (
          <Link key={member.metadata.name} kubeObject={member}>
            {member.metadata.name}
          </Link>
        ))}
      </Stack>
    </Expandable>
  );
}

/** Watches the bindings itself; the sets are only read to resolve each binding's reference. */
function ClusterSetBindings({ sets }: { sets: ReturnType<typeof ManagedClusterSet.useList> }) {
  const { t } = useTranslation();
  const conditionColumn = useConditionColumn();
  const clusters = useOCMPageClusters();
  const namespace = useSelectedNamespaces();
  const bindings = ManagedClusterSetBinding.useList({ clusters, namespace });
  return (
    <OCMResourceList<ManagedClusterSetBinding>
      id="ocm-clustersetbindings"
      title={t('Cluster Set Bindings')}
      namespaced
      resource={t('cluster set bindings')}
      empty={t('No cluster set bindings found.')}
      result={bindings}
      columns={[
        customResourceNameColumn(t('Name'), ManagedClusterSetBinding),
        'cluster',
        'namespace',
        {
          label: t('Referenced cluster set'),
          getValue: b => {
            if (hubListState(sets, b.cluster) !== 'ready') return t('Unknown');
            const set = sets.items.find(
              s => s.cluster === b.cluster && s.metadata.name === b.metadata.name
            );
            return !set
              ? t('Missing')
              : set.metadata.deletionTimestamp
              ? t('Deleting')
              : set.metadata.name;
          },
        },
        conditionColumn(t('Bound'), 'Bound'),
        {
          label: t('Reason'),
          getValue: binding =>
            getConditionStatus(binding.jsonData.status?.conditions, 'Bound')?.reason || '-',
        },
        {
          label: t('Actions'),
          getValue: () => '',
          render: binding => <UnbindSet key={identityKey(binding)} binding={binding} />,
        },
        'age',
      ]}
    />
  );
}

export default function ClusterSets() {
  const { t } = useTranslation();
  const clusters = useOCMPageClusters();
  const sets = ManagedClusterSet.useList({ clusters });
  const members = ManagedCluster.useList({ clusters });
  const relatedError = members.error ?? watchWarning(members);
  const stateLabel = (state: Exclude<HubListState, 'ready'>) =>
    state === 'unavailable' ? t('Unavailable') : t('Loading…');

  // Match each set once per data change, not once per cell render.
  const membersBySet = useMemo(
    () =>
      new Map(
        (sets.items ?? []).map(set => [
          set.jsonData,
          (members.items ?? []).filter(
            member =>
              member.cluster === set.cluster && clusterSetContains(set.jsonData, member.jsonData)
          ),
        ])
      ),
    [sets.items, members.items]
  );
  const membersOf = (set: ManagedClusterSet) => {
    const state = hubListState(members, set.cluster);
    return { state, items: state === 'ready' ? membersBySet.get(set.jsonData) ?? [] : [] };
  };

  return (
    <>
      <CreateSet />
      {relatedError && (
        <ResourceErrorNotice
          resource={t('managed clusters')}
          error={relatedError}
          hasData={!!members.items?.length}
        />
      )}
      <OCMResourceList<ManagedClusterSet>
        id="ocm-clustersets"
        title={t('Cluster Sets')}
        resource={t('cluster sets')}
        empty={t('No cluster sets found.')}
        result={sets}
        relatedList={members}
        columns={[
          {
            label: t('Name'),
            getValue: s => s.metadata.name,
            render: s => <Link kubeObject={s}>{s.metadata.name}</Link>,
          },
          'cluster',
          {
            label: t('Managed namespaces on spokes'),
            getValue: set =>
              list(set.jsonData.spec?.managedNamespaces)
                .map(r => r.name)
                .join(', ') || '-',
          },
          {
            label: t('Selector'),
            getValue: set => clusterSetSelectorType(set.jsonData),
          },
          {
            label: t('Managed Clusters'),
            getValue: set => {
              const { state, items } = membersOf(set);
              return state === 'ready' ? items.length : stateLabel(state);
            },
            render: set => {
              const { state, items: matches } = membersOf(set);
              if (state !== 'ready') return stateLabel(state);
              if (!matches.length) return '0';
              return (
                <MemberList
                  members={matches}
                  summary={t('Members ({{countValue}})', { countValue: matches.length })}
                />
              );
            },
          },
          {
            label: t('Actions'),
            getValue: () => '',
            render: set => <BindSet key={identityKey(set)} set={set} />,
          },
          'age',
        ]}
      />
      <ClusterSetBindings sets={sets} />
    </>
  );
}
