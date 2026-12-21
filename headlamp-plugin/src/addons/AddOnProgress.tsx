import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { useEffect, useState } from 'react';
import AddOnLink from '../common/AddOnLink';
import { YamlDiff } from '../common/ChangePreview';
import { conditionSummary } from '../common/conditionStatus';
import { Expandable } from '../common/Expandable';
import { LiveResource } from '../common/LiveResource';
import PlacementLink from '../common/PlacementLink';
import { toYaml } from '../common/SpecEditor';
import { serverHash } from '../managed/serverHash';
import { Strategy } from '../manifestworkreplicaset/Rollout';
import { addonGroup, list } from '../map/resources';
import { AddOnDeploymentConfig, AddOnTemplate } from '../resources';
import { ClusterManagementAddOn } from '../resources';
import { ConfigReference, configState } from './configuration';

// The built-in configuration types have their own detail pages and comparable hashes.
function configType({ group, resource }: ConfigReference) {
  if (group !== addonGroup) return;
  if (resource === 'addontemplates') return AddOnTemplate;
  if (resource === 'addondeploymentconfigs') return AddOnDeploymentConfig;
}

export function ConfigProgress({ hub, configs }: { hub: string; configs: unknown }) {
  const { t } = useTranslation();
  const rows = list<ConfigReference>(configs);
  if (!rows.length) return <>-</>;
  function reference(row: ConfigReference, c: ConfigReference['desiredConfig']) {
    if (!c?.name) return '-';
    const path = [c.namespace, c.name].filter(Boolean).join('/');
    const route = configType(row)?.detailsRoute;
    return (
      <>
        {route ? (
          <Link routeName={route} params={{ cluster: hub, name: c.name, namespace: c.namespace }}>
            {path}
          </Link>
        ) : (
          <LiveResource
            cluster={hub}
            address={{
              group: row.group || '',
              resource: row.resource,
              name: c.name,
              namespace: c.namespace,
            }}
          />
        )}
        {c.specHash && <code title={c.specHash}> · {c.specHash.slice(0, 10)}</code>}
      </>
    );
  }
  return (
    <>
      {rows.map(row => (
        <div
          key={[
            row.group,
            row.resource,
            row.desiredConfig?.namespace,
            row.desiredConfig?.name,
            row.lastAppliedConfig?.namespace,
            row.lastAppliedConfig?.name,
          ].join('/')}
        >
          <strong>
            {row.resource} · {t(configState(row))}
          </strong>
          <div>
            {t('Desired')} · {reference(row, row.desiredConfig)}
          </div>
          <div>
            {t('Applied')} · {reference(row, row.lastAppliedConfig)}
          </div>
          <div>
            {t('Last known good')} · {reference(row, row.lastKnownGoodConfig)}
          </div>
          {configType(row) &&
            row.lastKnownGoodConfig?.specHash &&
            row.desiredConfig?.specHash &&
            row.lastKnownGoodConfig.specHash !== row.desiredConfig.specHash && (
              <Expandable title={t('Compare last known good')}>
                <KnownConfig hub={hub} row={row} />
              </Expandable>
            )}
        </div>
      ))}
    </>
  );
}

export function AddOnProgress({ addon }: { addon: ClusterManagementAddOn }) {
  const { t } = useTranslation();
  const dependencies = list(addon.jsonData.spec?.dependencies);
  const progress = list(addon.jsonData.status?.installProgressions);
  const placements = list(addon.jsonData.spec?.installStrategy?.placements);
  const placementColumn = {
    label: 'Placement',
    getter: (r: Record<string, any>) => (
      <PlacementLink hub={addon.cluster} namespace={r.namespace} name={r.name}>
        {r.namespace}/{r.name}
      </PlacementLink>
    ),
  };
  return (
    <>
      {!!placements.length && (
        <SimpleTable
          data={placements}
          columns={[
            placementColumn,
            {
              label: t('Rollout strategy'),
              getter: r => <Strategy strategy={r.rolloutStrategy} />,
            },
            {
              label: t('Configuration'),
              getter: r =>
                list(r.configs)
                  .map(c => [c.resource, c.namespace, c.name].filter(Boolean).join('/'))
                  .join(', ') || '-',
            },
          ]}
        />
      )}
      {!!dependencies.length && (
        <SimpleTable
          data={dependencies}
          columns={[
            {
              label: t('Dependency'),
              getter: r => <AddOnLink hub={addon.cluster} name={r.name} />,
            },
            {
              label: t('Type'),
              getter: r => (r.type === 'Optional' ? t('Optional') : t('Required')),
            },
            {
              label: t('Impact if missing'),
              getter: r => r.message || t(r.type === 'Optional' ? 'Degraded' : 'Unavailable'),
            },
          ]}
        />
      )}
      {!!progress.length && (
        <SimpleTable
          data={progress}
          columns={[
            placementColumn,
            {
              label: t('Configuration'),
              getter: r => <ConfigProgress hub={addon.cluster} configs={r.configReferences} />,
            },
            {
              label: t('Conditions'),
              getter: r => conditionSummary(list(r.conditions)),
            },
          ]}
        />
      )}
    </>
  );
}

// The add-on framework hashes the Go JSON representation without metadata or status.
function configJSON(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(configJSON).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.keys(value)
        .sort()
        .map(k => configJSON(k) + ':' + configJSON(value[k]))
        .join(',') +
      '}'
    );
  return JSON.stringify(value).replace(
    /[<>&\u2028\u2029]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
  );
}
function KnownConfig({ hub, row }: { hub: string; row: ConfigReference }) {
  const { t } = useTranslation();
  const type = configType(row);
  const old = row.lastKnownGoodConfig;
  const next = row.desiredConfig;
  const [a, errA] = type.useGet(old.name, old.namespace, { cluster: hub });
  const [b, errB] = type.useGet(next.name, next.namespace, { cluster: hub });
  const [verified, setVerified] = useState<string>();
  const key = JSON.stringify([
    old,
    next,
    a?.metadata.resourceVersion,
    b?.metadata.resourceVersion,
    hub,
  ]);
  useEffect(() => {
    let live = true;
    if (a && b && !errA && !errB)
      Promise.all([a, b].map(x => serverHash(configJSON({ spec: x.jsonData.spec }))))
        .then(([l, r]) => {
          if (live) setVerified(l === old.specHash && r === next.specHash ? key : 'missing');
        })
        .catch(() => {
          if (live) setVerified('missing');
        });
    return () => {
      live = false;
    };
  }, [a, b, errA, errB, key, old.specHash, next.specHash]);
  if (errA || errB || verified === 'missing')
    return <p>{t('The reported revision is unavailable.')}</p>;
  return verified === key && a && b ? (
    <YamlDiff before={toYaml(a.jsonData.spec)} after={toYaml(b.jsonData.spec)} />
  ) : (
    <>{t('Loading…')}</>
  );
}
