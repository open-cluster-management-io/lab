import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SectionBox, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { conditionSummary } from '../common/conditionStatus';
import { Expandable } from '../common/Expandable';
import ManagedClusterLink from '../common/ManagedClusterLink';
import PlacementLink from '../common/PlacementLink';
import { isResourceListLoading, ResourceErrorNotice, scopedList } from '../common/ResourceState';
import { hostingClusterClaim, isHostedMode, list } from '../map/resources';
import {
  ClusterClaim,
  ClusterProperty,
  Klusterlet,
  ManagedCluster,
  ManagedClusterSet,
  Placement,
} from '../resources';
import { claimComparison, claimSelectorChanges, claimSourceEnabled } from './claims';
import { useHeadlampClustersForSpoke } from './headlampClustersForSpoke';

function ClaimPlacements({
  cluster,
  rows,
}: {
  cluster: ManagedCluster;
  rows: ReturnType<typeof claimComparison>;
}) {
  const { t } = useTranslation();
  const result = scopedList(Placement.useList({ clusters: [cluster.cluster] }), cluster.cluster);
  if (result.error) return <ResourceErrorNotice resource="Placement" error={result.error} />;
  if (isResourceListLoading(result)) return <p>{t('Loading…')}</p>;
  const impact = claimSelectorChanges(result.items, rows);
  const used = result.items.flatMap(p =>
    list(p.jsonData.spec?.predicates).flatMap(pred => {
      const selector = pred.requiredClusterSelector?.labelSelector;
      const keys = [
        ...Object.keys(selector?.matchLabels ?? {}),
        ...list(selector?.matchExpressions).map(e => e.key),
      ];
      return keys.map(key => ({ p, key }));
    })
  );
  if (!impact.length && !used.length) return null;
  return (
    <>
      <p>
        {t(
          'Claim selector changes after synchronization. Other predicates and ranking can affect selection.'
        )}
      </p>
      {used.map(({ p, key }, i) => (
        <div key={i}>
          <PlacementLink hub={p.cluster} name={p.metadata.name} namespace={p.metadata.namespace}>
            {p.metadata.namespace}/{p.metadata.name}
          </PlacementLink>{' '}
          · {key} = {cluster.metadata.labels?.[key] ?? '-'}
        </div>
      ))}
      {impact.map(({ p, name, before, after }) => (
        <div key={p.metadata.uid + name}>
          <PlacementLink
            hub={cluster.cluster}
            name={p.metadata.name}
            namespace={p.metadata.namespace}
          >
            {p.metadata.namespace}/{p.metadata.name}
          </PlacementLink>
          {' · '}
          {name} · {before ? t('Matches') : t('Mismatch')} → {after ? t('Matches') : t('Mismatch')}
        </div>
      ))}
    </>
  );
}

function CompareClaims({
  cluster,
  connection,
  host,
}: {
  cluster: ManagedCluster;
  connection: string;
  host?: string;
}) {
  const { t } = useTranslation();
  const scope = { clusters: [connection] };
  const claims = scopedList(ClusterClaim.useList(scope));
  const properties = scopedList(ClusterProperty.useList(scope));
  const agents = scopedList(
    Klusterlet.useList({ clusters: host === undefined ? [connection] : host ? [host] : [] })
  );
  const matches = agents.items?.filter(
    a =>
      !a.metadata.deletionTimestamp &&
      (host === undefined
        ? a.cluster === connection &&
          !isHostedMode(a.deployMode) &&
          (!a.clusterName || a.clusterName === cluster.metadata.name)
        : a.cluster === host &&
          isHostedMode(a.deployMode) &&
          a.clusterName === cluster.metadata.name)
  );
  const agent =
    !agents.error && !agents.isFetching && matches?.length === 1 ? matches[0] : undefined;
  const results = { ClusterClaim: claims, ClusterProperty: properties };
  for (const [kind, result] of Object.entries(results)) {
    if (
      result.error?.status === 404 ||
      (result.error && claimSourceEnabled(agent?.jsonData.spec, kind) === false)
    )
      continue;
    if (result.error)
      return <ResourceErrorNotice resource={kind + ' · ' + connection} error={result.error} />;
    if (isResourceListLoading(result) || result.isFetching) return <p>{t('Loading…')}</p>;
  }
  const rows = claimComparison(
    cluster,
    claims.error ? [] : claims.items,
    properties.error ? [] : properties.items,
    agent
  );
  return (
    <>
      <h4>{connection}</h4>
      {agent &&
        ['clusterLabels', 'clusterAnnotations'].map(key => {
          const entries = Object.entries(
            agent.jsonData.spec?.registrationConfiguration?.[key] ?? {}
          );
          const data =
            key === 'clusterLabels' ? cluster.metadata.labels : cluster.metadata.annotations;
          return (
            entries.length > 0 && (
              <div key={key}>
                <strong>
                  {key} · {t('Registration → hub')}
                </strong>
                {entries.map(([name, value]) => (
                  <div key={name}>
                    {name} ·{' '}
                    {key === 'clusterAnnotations'
                      ? data?.[name] === value
                        ? t('Matches')
                        : t('Mismatch')
                      : String(value) + ' → ' + (data?.[name] ?? '-')}
                  </div>
                ))}
              </div>
            )
          );
        })}
      {agents.error && agents.error.status !== 404 && (
        <ResourceErrorNotice resource="Klusterlet" error={agents.error} />
      )}
      {!agent && <p>{t('Agent configuration unknown')}</p>}
      <SimpleTable
        data={rows}
        columns={[
          { label: t('Name'), datum: 'name' },
          { label: t('Hub'), getter: r => r.hub ?? '-' },
          { label: 'ClusterClaim', getter: r => r.claim?.claimValue ?? '-' },
          { label: 'ClusterProperty', getter: r => r.property?.claimValue ?? '-' },
          { label: t('Source'), getter: r => r.source || '-' },
          { label: t('Status'), getter: r => t(r.state) },
        ]}
      />
      {agent && <ClaimPlacements cluster={cluster} rows={rows} />}
    </>
  );
}

function VerifiedSpokes({ cluster, host }: { cluster: ManagedCluster; host?: string }) {
  const { t } = useTranslation();
  const spokes = useHeadlampClustersForSpoke(cluster.cluster, cluster.metadata.name);
  const hosts = useHeadlampClustersForSpoke(cluster.cluster, host);
  const hostConnection = host ? (hosts.length === 1 ? hosts[0].name : '') : undefined;
  return spokes.length ? (
    <>
      {spokes.map(c => (
        <CompareClaims key={c.name} cluster={cluster} connection={c.name} host={hostConnection} />
      ))}
    </>
  ) : (
    <p>{t('No verified spoke connection.')}</p>
  );
}

export function SpokeReports({ cluster }: { cluster: ManagedCluster }) {
  const { t } = useTranslation();
  const namespaces = list(cluster.jsonData.status?.managedNamespaces);
  const host = hostingClusterClaim(cluster.clusterClaims);
  return (
    <>
      {!!namespaces.length && (
        <SectionBox title={t('Managed namespaces on spokes')}>
          <SimpleTable
            data={namespaces}
            columns={[
              { label: t('Namespace'), datum: 'name' },
              {
                label: 'ManagedClusterSet',
                getter: r => (
                  <Link
                    routeName={ManagedClusterSet.detailsRoute}
                    params={{ cluster: cluster.cluster, name: r.clusterSet }}
                  >
                    {r.clusterSet}
                  </Link>
                ),
              },
              { label: t('Conditions'), getter: r => conditionSummary(r.conditions ?? []) },
            ]}
          />
        </SectionBox>
      )}
      <SectionBox title={t('Cluster Claims')}>
        {host && (
          <p>
            {t('Reported hosting cluster')} ·{' '}
            <ManagedClusterLink hub={cluster.cluster} name={host} />
          </p>
        )}
        {!!cluster.clusterClaims.length && (
          <SimpleTable
            data={cluster.clusterClaims}
            columns={[
              { label: t('Name'), datum: 'name' },
              { label: t('Value'), datum: 'value' },
            ]}
          />
        )}
        <Expandable title={t('Compare with spoke claims')}>
          <VerifiedSpokes
            cluster={cluster}
            host={host === cluster.metadata.name ? undefined : host}
          />
        </Expandable>
      </SectionBox>
    </>
  );
}
