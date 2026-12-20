import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SectionBox, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import ManagedClusterLink from '../common/ManagedClusterLink';
import PlacementLink from '../common/PlacementLink';
import { readableItems, ResourceErrorNotice, scopedList } from '../common/ResourceState';
import { list } from '../map/resources';
import { useDecisionReports } from '../placements/reports';
import { targetsByPlacement } from '../placements/selection';
import { PlacementBinding, Policy, PolicySet } from '../resources';

export default function PolicyPaths({ policy }: { policy: Policy }) {
  const { t } = useTranslation();
  const cluster = policy.cluster;
  const namespace = policy.metadata.namespace;
  const scope = { clusters: [cluster], namespace };
  const bindings = scopedList(PlacementBinding.useList(scope), cluster);
  const decisions = useDecisionReports(cluster, namespace);
  const targets = targetsByPlacement(readableItems(decisions), decisions.empty);
  function link(type: typeof PolicySet | typeof PlacementBinding, name: string) {
    return name ? (
      <Link routeName={type.detailsRoute} params={{ cluster, namespace, name }}>
        {name}
      </Link>
    ) : (
      '-'
    );
  }
  const reports = new Map(list(policy.jsonData.status?.status).map(row => [row.clustername, row]));
  const paths = list(policy.jsonData.status?.placement).map(p => {
    const binding = readableItems(bindings).find(
      b => b.metadata.name === p.placementBinding
    )?.jsonData;
    const clusters = Array.isArray(p.decisions)
      ? list(p.decisions).map(c => c.clusterName)
      : Array.from(targets.get(p.placement) ?? []);
    const pending = !Array.isArray(p.decisions) && !!p.placement && !targets.has(p.placement);
    const excluded = new Set(list(p.exclusions).map(c => c.clusterName));
    return { p, binding, pending, clusters: clusters.filter(n => !excluded.has(n)), excluded };
  });
  return (
    <SectionBox title={t('Policy distribution')}>
      {bindings.error && <ResourceErrorNotice resource="PlacementBinding" error={bindings.error} />}
      {decisions.error && (
        <ResourceErrorNotice resource={decisions.resource} error={decisions.error} />
      )}
      <p>
        {t(
          'Placement candidates may be restricted by other bindings. See cluster compliance for actual reports.'
        )}
      </p>
      <SimpleTable
        data={paths}
        columns={[
          { label: 'PolicySet', getter: r => link(PolicySet, r.p.policySet) },
          { label: 'PlacementBinding', getter: r => link(PlacementBinding, r.p.placementBinding) },
          {
            label: t('Binding overrides'),
            getter: r =>
              r.p.placementBinding && !r.binding
                ? t('Unknown')
                : [r.binding?.subFilter, r.binding?.bindingOverrides?.remediationAction]
                    .filter(Boolean)
                    .join(' · ') || '-',
          },
          {
            label: 'Placement',
            getter: ({ p }) =>
              p.placement ? (
                <PlacementLink hub={cluster} namespace={namespace} name={p.placement} />
              ) : (
                p.placementRule || '-'
              ),
          },
          {
            label: t('Selected Clusters'),
            getter: r =>
              r.pending
                ? t('Waiting for placement decisions')
                : r.clusters.length
                ? r.clusters.map(n => (
                    <div key={n}>
                      <ManagedClusterLink hub={cluster} name={n} /> ·{' '}
                      {t(reports.get(n)?.compliant || 'Unknown')}
                    </div>
                  ))
                : '-',
          },
          {
            label: t('Excluded'),
            getter: r =>
              r.excluded.size
                ? [...r.excluded].map(n => (
                    <div key={n}>
                      {n}{' '}
                      {list(reports.get(n)?.remainingBindings).map(b => (
                        <span key={b.placementBinding}>
                          {' '}
                          · {t('Still distributed by')} {link(PlacementBinding, b.placementBinding)}
                        </span>
                      ))}
                    </div>
                  ))
                : '-',
          },
        ]}
      />
    </SectionBox>
  );
}
