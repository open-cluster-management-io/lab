import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import ConnectionSections from '../common/ConnectionSections';
import { namespacedObjectLink } from '../common/CustomResourceLink';
import { Expandable } from '../common/Expandable';
import { namespaceAllowed } from '../common/namespaces';
import {
  isResourceListLoading,
  readableItems,
  ResourceListState,
  scopedList,
  withoutStaleItems,
} from '../common/ResourceState';
import { list } from '../map/resources';
import { FleetHub, FleetSpoke } from '../resources';

export function fleetDifferences(item: FleetHub | FleetSpoke) {
  const { spec, status } = item.jsonData;
  const issues: { state: string; reason: string }[] = [];
  if (
    item.metadata.deletionTimestamp ||
    status?.phase === 'Initializing' ||
    status?.phase === 'Joining'
  )
    return issues;
  for (const condition of list(status?.conditions)) {
    if (condition.wantStatus && condition.status !== condition.wantStatus)
      issues.push({
        state: 'Reconciliation issue',
        reason: [condition.type, condition.reason, condition.message].filter(Boolean).join(' · '),
      });
  }
  if (status?.phase === 'Unhealthy' && !issues.length)
    issues.push({ state: 'Reconciliation issue', reason: status.phase });
  const hub = item.kind === 'Hub';
  const requested: Record<string, any>[] = hub
    ? list(spec?.hubAddOns)
    : list(spec?.addOns).map(a => ({ name: a.configName }));
  const actual: Record<string, any>[] = hub
    ? list(status?.installedHubAddOns)
    : list<string>(status?.enabledAddons).map(name => ({ name }));
  if (!status?.phase && !actual.length && requested.length) {
    issues.push({ state: 'Awaiting add-on report', reason: requested.map(a => a.name).join(', ') });
    return issues;
  }
  const version = bundleVersion(item);
  for (const addon of requested) {
    const matches = actual.filter(a => a.name === addon.name);
    if (matches.length > 1) {
      issues.push({
        state: 'Ambiguous add-on reports',
        reason: matches
          .map(r => [r.namespace, r.name, r.bundleVersion].filter(Boolean).join('/'))
          .sort()
          .join(', '),
      });
      continue;
    }
    const found = matches[0];
    if (!found) issues.push({ state: 'Requested add-on missing', reason: addon.name });
    else if (
      hub &&
      ((found.namespace || '') !== (addon.installNamespace || '') ||
        found.bundleVersion !== version)
    ) {
      const location = (ns: string, v: string) => [ns, addon.name, v].filter(Boolean).join('/');
      issues.push({
        state: 'Add-on configuration differs',
        reason:
          location(found.namespace, found.bundleVersion) +
          ' → ' +
          location(addon.installNamespace, version),
      });
    }
  }
  for (const addon of actual)
    if (!requested.some(a => a.name === addon.name))
      issues.push({ state: 'Unrequested add-on', reason: addon.name });
  return issues;
}

function Reconcile({ item }: { item: FleetHub | FleetSpoke }) {
  const { t } = useTranslation();
  const { status } = item.jsonData;
  const conditions = list(status?.conditions);
  const problems = fleetDifferences(item);
  const revision = status?.clusterManagerHash || status?.klusterletHash;
  return (
    <>
      {item.metadata.deletionTimestamp ? t('Deleting') : status?.phase || t('Unknown')}
      {problems.map(c => (
        <div key={c.state + c.reason}>
          {t(c.state)} · {c.reason}
        </div>
      ))}
      <Expandable title={t('Reconciliation details')}>
        {revision && (
          <p>
            {t('Reported configuration hash')} · <code>{revision}</code>
          </p>
        )}
        {conditions.map(c => (
          <p key={c.type}>
            {c.type} · {c.status} · {c.reason} · {c.message} · {c.lastTransitionTime}
          </p>
        ))}
      </Expandable>
    </>
  );
}

export function spokeHub(spoke: FleetSpoke, hubs: FleetHub[]) {
  const ref = spoke.jsonData.spec?.hubRef;
  return hubs.find(
    h =>
      h.cluster === spoke.cluster &&
      h.metadata.name === ref?.name &&
      h.metadata.namespace === ref?.namespace
  );
}
export function missingHub(spoke: FleetSpoke, hubs: FleetHub[], allowed: string[]) {
  const ref = spoke.jsonData.spec?.hubRef;
  if (
    spoke.metadata.deletionTimestamp ||
    !ref?.name ||
    !ref.namespace ||
    !namespaceAllowed(allowed, ref.namespace)
  )
    return;
  if (!spokeHub(spoke, hubs)) return ref.namespace + '/' + ref.name;
}

function bundleVersion(hub: FleetHub) {
  const manager = hub.jsonData.spec?.clusterManager;
  return manager ? manager.source?.bundleVersion || 'default' : 'latest';
}
function bundle(hub: FleetHub) {
  const source = hub.jsonData.spec?.clusterManager?.source;
  return [source?.registry, bundleVersion(hub)].filter(Boolean).join(' · ');
}

function FleetResources({ cluster }: { cluster: string }) {
  const { t } = useTranslation();
  const scope = { clusters: [cluster] };
  const hubs = scopedList(FleetHub.useList(scope), cluster);
  const spokes = scopedList(FleetSpoke.useList(scope), cluster);
  const parent = (s: FleetSpoke) => spokeHub(s, readableItems(hubs));
  return (
    <>
      <p>
        {t(
          'Spokes inherit the requested bundle from their Hub. Installed add-on versions and reconciliation conditions come from status.'
        )}
      </p>
      <h3>Hub</h3>
      <ResourceListState
        resource="Hub"
        result={withoutStaleItems(hubs)}
        empty={t('No hubs found.')}
      >
        {items => (
          <SimpleTable
            data={items}
            columns={[
              { label: 'Hub', getter: namespacedObjectLink },
              { label: t('Requested bundle'), getter: bundle },
              { label: t('Status'), getter: item => <Reconcile item={item} /> },
              {
                label: t('Requested add-ons'),
                getter: h =>
                  list(h.jsonData.spec?.hubAddOns)
                    .map(a => a.name)
                    .join(', ') || '-',
              },
              {
                label: t('Installed add-ons'),
                getter: h =>
                  list(h.jsonData.status?.installedHubAddOns)
                    .map(a => [a.namespace, a.name, a.bundleVersion].filter(Boolean).join(' / '))
                    .join(', ') || '-',
              },
            ]}
          />
        )}
      </ResourceListState>
      <h3>Spoke</h3>
      <ResourceListState
        resource="Spoke"
        result={withoutStaleItems(spokes)}
        empty={t('No spokes found.')}
      >
        {items => (
          <SimpleTable
            data={items}
            columns={[
              { label: 'Spoke', getter: namespacedObjectLink },
              {
                label: 'Hub',
                getter: s => {
                  const h = parent(s);
                  const ref = s.jsonData.spec?.hubRef;
                  const missing =
                    !hubs.error &&
                    !hubs.isFetching &&
                    !isResourceListLoading(hubs) &&
                    missingHub(s, hubs.items, K8s.cluster.getAllowedNamespaces(cluster));
                  return missing ? (
                    missing + ' · ' + t('Hub reference missing')
                  ) : h ? (
                    <>
                      {namespacedObjectLink(h)}
                      {h.metadata.deletionTimestamp && ' · ' + t('Deleting')}
                    </>
                  ) : (
                    [ref?.namespace, ref?.name, t('Unknown')].join(' / ')
                  );
                },
              },
              {
                label: t('Requested bundle'),
                getter: s => {
                  const h = parent(s);
                  return h && !h.metadata.deletionTimestamp ? bundle(h) : t('Unknown');
                },
              },
              {
                label: 'ManagedCluster',
                getter: s => s.jsonData.status?.managedClusterName || '-',
              },
              { label: 'Klusterlet', getter: s => s.jsonData.spec?.klusterlet?.mode || 'Default' },
              { label: t('Status'), getter: s => <Reconcile item={s} /> },
              {
                label: t('Requested add-ons'),
                getter: s =>
                  list(s.jsonData.spec?.addOns)
                    .map(a => a.configName)
                    .join(', ') || '-',
              },
              {
                label: t('Enabled add-ons'),
                getter: s => list<string>(s.jsonData.status?.enabledAddons).join(', ') || '-',
              },
            ]}
          />
        )}
      </ResourceListState>
    </>
  );
}

export function FleetConfig() {
  return (
    <ConnectionSections title="FleetConfig">
      {cluster => <FleetResources cluster={cluster} />}
    </ConnectionSections>
  );
}
