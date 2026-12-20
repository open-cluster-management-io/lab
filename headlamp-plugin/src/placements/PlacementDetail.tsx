import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import {
  ConditionsTable,
  DetailsGrid,
  SectionBox,
  SimpleTable,
} from '@kinvolk/headlamp-plugin/lib/components/common';
import { Expandable } from '../common/Expandable';
import ManagedClusterLink from '../common/ManagedClusterLink';
import {
  accessLost,
  ResourceErrorNotice,
  ResourceListState,
  ResourceUnavailable,
  scopedList,
} from '../common/ResourceState';
import { SpecEditor } from '../common/SpecEditor';
import { ConditionStatusLabel } from '../common/StatusLabel';
import { DetailCoordinates, useDetailCoordinates } from '../common/useDetailCoordinates';
import { identityKey } from '../common/writes';
import { getConditionStatus } from '../helpers';
import { decisionGroupIndexLabel, decisionGroupNameLabel, placementLabel } from '../map/resources';
import { Placement, PlacementDecision } from '../resources';
import Candidates from './Candidates';
import { CreateDistribution } from './CreateDistribution';
import { DecisionSync } from './DecisionSync';
import { AffectedResources, SchedulingWarnings } from './Impact';
import PlacementScores, { ScoreUpdates } from './PlacementScores';
import { completeReport, reportProblem, reportsNoClusters } from './reports';
import type { Toleration } from './selection';

const selectorText = (selector?: object) => K8s.labelSelectorToQuery(selector ?? {}) || '-';

interface DecisionGroup {
  decisionGroupIndex: number;
  decisionGroupName?: string;
  decisions?: string[];
  clusterCount: number;
}

function groupLabel(index?: number | string, name?: string) {
  return (
    [index !== undefined && index !== '' ? `#${index}` : '', name].filter(Boolean).join(' · ') ||
    '-'
  );
}

export default function PlacementDetail(selected: DetailCoordinates = {}) {
  const { t } = useTranslation();
  const { namespace, name, cluster: connection } = useDetailCoordinates(selected);
  const [placement, error] = Placement.useGet(name!, namespace, { cluster: connection });
  const decisions = scopedList(
    PlacementDecision.useList({
      clusters: placement ? [placement.cluster] : [],
      namespace,
      labelSelector: `${placementLabel}=${name}`,
    }),
    placement?.cluster
  );

  if (!placement || accessLost(error)) {
    return (
      <ResourceUnavailable
        title="Placement"
        resource="Placement"
        loading={t('Loading Placement…')}
        error={error}
      />
    );
  }

  const satisfied = getConditionStatus(placement.jsonData.status?.conditions, 'PlacementSatisfied');
  const spec = placement.jsonData.spec;
  const predicates = spec?.predicates ?? [];
  const groups: DecisionGroup[] = placement.jsonData.status?.decisionGroups ?? [];
  const groupByDecision = new Map<string, DecisionGroup>();
  for (const group of groups) {
    for (const decision of group.decisions ?? []) groupByDecision.set(decision, group);
  }
  const confirmedEmpty = decisions.items?.length === 0 && reportsNoClusters(placement);
  const pending =
    !decisions.items ||
    !!decisions.error ||
    (!confirmedEmpty && !completeReport(placement, decisions.items));
  const selectedClusters = pending
    ? undefined
    : decisions.items?.flatMap(decision => {
        const labels = decision.metadata.labels;
        const group = groupByDecision.get(decision.metadata.name);
        const groupName = groupLabel(
          labels?.[decisionGroupIndexLabel] ?? group?.decisionGroupIndex,
          labels?.[decisionGroupNameLabel] ?? group?.decisionGroupName
        );
        return decision.decisions.map(row => ({ ...row, groupName }));
      });

  const reported = decisions.isFetching ? undefined : selectedClusters;
  const selectedNames = reported && new Set(reported.map(c => c.clusterName));
  // OCM omits zero-valued scores, while disabling score reporting omits the entire column.
  const scored =
    !!placement.jsonData.status?.lastScoreUpdateTime || reported?.some(c => c.score !== undefined);
  const scores = new Map(reported?.map(c => [c.clusterName, c.score ?? (scored ? 0 : undefined)]));
  return (
    <>
      {error && <ResourceErrorNotice error={error} resource="Placement" hasData />}
      <SchedulingWarnings metadata={placement.metadata} spec={spec} />
      <DetailsGrid
        noDefaultActions
        resourceType={Placement}
        actions={[
          <CreateDistribution
            key={identityKey(placement)}
            placement={placement}
            disabled={!!error}
          />,
          <SpecEditor
            key="edit-placement"
            preview={proposed => (
              <Candidates
                placement={placement}
                proposed={proposed}
                selected={selectedNames}
                scores={scores}
              />
            )}
            item={placement}
            currentTargets={reported?.map(c => c.clusterName)}
            disabled={!!error}
          />,
        ]}
        name={placement.metadata.name}
        cluster={placement.cluster}
        namespace={placement.metadata.namespace}
        withEvents
        extraInfo={[
          {
            name: t('Namespace'),
            value: placement.metadata.namespace,
          },
          {
            name: t('Cluster Sets'),
            value: spec?.clusterSets?.join(', ') || t('All bound cluster sets'),
          },
          {
            name: t('Requested Clusters'),
            value: spec?.numberOfClusters?.toString() ?? t('Any'),
          },
          {
            name: t('Selected Clusters'),
            value: pending ? t('Unknown') : placement.numberOfSelectedClusters.toString(),
          },
          {
            name: t('Status'),
            value: (
              <ConditionStatusLabel
                status={satisfied?.status}
                whenTrue={t('Satisfied')}
                whenFalse={t('Not Satisfied')}
              />
            ),
          },
        ]}
        extraSections={[
          {
            id: 'ocm.selection-criteria',
            section: (
              <SectionBox title={t('Selection Criteria')}>
                <Expandable title={t('Affected distributions')}>
                  <AffectedResources
                    hub={placement.cluster}
                    namespace={placement.metadata.namespace}
                    name={placement.metadata.name}
                  />
                </Expandable>
                {predicates.length ? (
                  <>
                    <p>{t('A cluster must match all conditions in at least one row.')}</p>
                    <SimpleTable
                      data={predicates}
                      columns={[
                        {
                          label: t('Labels'),
                          getter: row => selectorText(row.requiredClusterSelector?.labelSelector),
                        },
                        {
                          label: t('Cluster Claims'),
                          getter: row => selectorText(row.requiredClusterSelector?.claimSelector),
                        },
                        {
                          label: 'CEL',
                          getter: row => {
                            const expressions: string[] =
                              row.requiredClusterSelector?.celSelector?.celExpressions ?? [];
                            return expressions.length
                              ? expressions.map((expression, index) => (
                                  <div key={index}>
                                    <code>{expression}</code>
                                  </div>
                                ))
                              : '-';
                          },
                        },
                      ]}
                    />
                  </>
                ) : (
                  <p>{t('No selection predicates.')}</p>
                )}
              </SectionBox>
            ),
          },
          {
            id: 'ocm.candidates',
            section: (
              <SectionBox title={t('Scheduling')}>
                <p>
                  {t('Sort by')} · {spec?.sortBy ?? 'ClusterName'}
                </p>
                <ScoreUpdates placement={placement} />
                {spec?.tolerations?.length > 0 && (
                  <SimpleTable
                    data={spec.tolerations as Toleration[]}
                    columns={[
                      { label: t('Tolerations'), getter: r => r.key || '*' },
                      { label: t('Operator'), getter: r => r.operator || 'Equal' },
                      { label: t('Value'), getter: r => r.value || '-' },
                      { label: t('Effect'), getter: r => r.effect || '*' },
                      { label: t('Seconds'), getter: r => r.tolerationSeconds ?? '∞' },
                    ]}
                  />
                )}
                <Expandable title={t('Why was a cluster selected or skipped?')}>
                  <Candidates placement={placement} selected={selectedNames} scores={scores} />
                </Expandable>
              </SectionBox>
            ),
          },
          {
            id: 'ocm.prioritizers',
            section: <PlacementScores placement={placement} />,
          },
          {
            id: 'ocm.decision-groups',
            section: groups.length ? (
              <SectionBox title={t('Decision Groups')}>
                <SimpleTable
                  data={groups}
                  columns={[
                    {
                      label: t('Decision Group'),
                      getter: (group: DecisionGroup) =>
                        groupLabel(group.decisionGroupIndex, group.decisionGroupName),
                    },
                    { label: t('Selected Clusters'), datum: 'clusterCount' },
                    {
                      label: 'PlacementDecision',
                      getter: (group: DecisionGroup) => group.decisions?.join(', ') || '-',
                    },
                  ]}
                />
              </SectionBox>
            ) : null,
          },
          {
            id: 'ocm.selected-clusters',
            section: (
              <SectionBox title={t('Selected Clusters')}>
                <ResourceListState
                  result={{ ...decisions, items: selectedClusters ?? [] }}
                  resource={t('placement decisions')}
                  empty={
                    pending
                      ? t('Waiting for placement decisions') +
                        ' · ' +
                        (decisions.items?.length ? reportProblem(placement, decisions.items) : '')
                      : t('No clusters selected.')
                  }
                >
                  {rows => (
                    <SimpleTable
                      data={rows}
                      columns={[
                        {
                          label: t('Cluster'),
                          getter: (row: { clusterName: string }) => (
                            <ManagedClusterLink hub={placement.cluster} name={row.clusterName} />
                          ),
                        },
                        { label: t('Decision Group'), datum: 'groupName' },
                        { label: t('Score'), getter: row => scores.get(row.clusterName) ?? '-' },
                        {
                          label: t('Reason'),
                          getter: (row: { reason: string }) => row.reason || '-',
                        },
                      ]}
                    />
                  )}
                </ResourceListState>
                {reported && (
                  <Expandable title={t('SIG Multicluster decision sync')}>
                    <DecisionSync placement={placement} sources={decisions.items} />
                  </Expandable>
                )}
              </SectionBox>
            ),
          },
          {
            id: 'ocm.conditions',
            section: (
              <SectionBox title={t('Conditions')}>
                <ConditionsTable resource={placement.jsonData} />
              </SectionBox>
            ),
          },
        ]}
      />
    </>
  );
}
