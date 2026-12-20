import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SectionBox, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { useEffect, useState } from 'react';
import CustomResourceLink, { crdName } from '../common/CustomResourceLink';
import { durationMs, elapsedTime } from '../common/duration';
import { namespaceAllowed } from '../common/namespaces';
import { ResourceErrorNotice, ResourceListState } from '../common/ResourceState';
import { gateEnabled, useHubManager } from '../common/useHubManager';
import { useNow } from '../common/useNow';
import { delegatedScheduling } from '../map/resources';
import { AddOnPlacementScore, ManagedCluster, Placement } from '../resources';

export function scoreUpdateWindow(rate: string, last: string | undefined, now: number) {
  const interval = durationMs(rate);
  if (!Number.isFinite(interval)) return;
  if (interval === 0 || !last) return { remaining: 0 };
  const start = Date.parse(last);
  if (!Number.isFinite(start) || start > now) return;
  const end = new Date(start + interval);
  if (!Number.isFinite(end.getTime())) return;
  return { remaining: Math.max(0, end.getTime() - now), eligibleAt: end.toISOString() };
}

export function ScoreUpdates({ placement }: { placement: Placement }) {
  const { t } = useTranslation();
  const enabled = gateEnabled(
    useHubManager(placement.cluster),
    'placementConfiguration',
    'PlacementDecisionScoreStatus'
  );
  const rate = placement.jsonData.spec?.scoreRateLimit ?? '1m';
  const last = placement.jsonData.status?.lastScoreUpdateTime;
  const now = useNow(enabled === true && !!last);
  if (delegatedScheduling(placement.metadata)) return null;
  const window = scoreUpdateWindow(rate, last, now);
  return (
    <>
      <p>
        PlacementDecisionScoreStatus ·{' '}
        {enabled === undefined ? t('Unknown') : enabled ? t('Enabled') : t('Disabled')}
      </p>
      <p>
        {t('Score update interval')} · {rate} · {t('Last score update')} · {last || '-'}
      </p>
      {enabled && (
        <p>
          {!window
            ? t('Score update timing unknown')
            : window.remaining > 0
            ? t('Score-only updates eligible at {{time}} · {{remaining}} remaining', {
                time: window.eligibleAt,
                remaining: elapsedTime(window.remaining),
              })
            : t('Score-only updates are not rate limited now.')}{' '}
          {t('Changes to selected clusters can be recorded immediately.')}
        </p>
      )}
    </>
  );
}

interface Prioritizer {
  weight?: number;
  scoreCoordinate: {
    type?: string;
    builtIn?: string;
    addOn?: { resourceName: string; scoreName: string };
  };
}

// The OCM scheduler starts Additive with two defaults, then replaces configured weights.
export function prioritizers(mode: string, configured: Prioritizer[] = []) {
  const builtIns = new Map<string, number>();
  if (mode === 'Additive') {
    builtIns.set('Balance', 1);
    builtIns.set('Steady', 1);
  }
  const addOns: { resourceName: string; scoreName: string; weight: number }[] = [];
  for (const { scoreCoordinate: coordinate, weight = 1 } of configured) {
    if (coordinate?.builtIn && (!coordinate.type || coordinate.type === 'BuiltIn'))
      builtIns.set(coordinate.builtIn, weight);
    if (coordinate?.type === 'AddOn' && coordinate.addOn)
      addOns.push({ ...coordinate.addOn, weight });
  }
  return { builtIns, addOns };
}

function ScoreReports({
  hub,
  addOns,
}: {
  hub: string;
  addOns: ReturnType<typeof prioritizers>['addOns'];
}) {
  const { t } = useTranslation();
  const members = ManagedCluster.useList({ clusters: [hub] });
  const allowed = K8s.cluster.getAllowedNamespaces(hub);
  const reports = AddOnPlacementScore.useList({ clusters: [hub] });
  const [now, setNow] = useState(Date.now);
  const rows = reports.items?.flatMap(report => {
    const validUntil = report.jsonData.status?.validUntil;
    const expires = validUntil ? Date.parse(validUntil) : Infinity;
    const expired = expires <= now;
    return addOns
      .filter(addOn => addOn.resourceName === report.metadata.name)
      .map(addOn => {
        const value = report.scores.find(score => score.name === addOn.scoreName)?.value;
        return {
          report,
          cluster: report.metadata.namespace,
          missing: '',
          ...addOn,
          value,
          validUntil,
          expires,
          expired,
          weighted: expired ? 0 : (value ?? 0) * addOn.weight,
        };
      });
  });
  if (rows && !members.error && !reports.error) {
    const known = new Set(rows.map(r => r.cluster + '/' + r.resourceName));
    for (const m of members.items ?? [])
      for (const a of addOns) {
        const cluster = m.metadata.name;
        if (known.has(cluster + '/' + a.resourceName)) continue;
        const hidden = !namespaceAllowed(allowed, cluster);
        rows.push({
          ...a,
          report: undefined,
          cluster,
          value: undefined,
          validUntil: undefined,
          expires: Infinity,
          expired: false,
          weighted: hidden ? undefined : 0,
          missing: hidden ? t('Outside allowed namespaces') : t('No report'),
        });
      }
  }
  const nextExpiry = rows?.reduce(
    (next, row) => (row.expired ? next : Math.min(next, row.expires)),
    Infinity
  );
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = setTimeout(
      () => setNow(Date.now()),
      Math.min(nextExpiry - Date.now(), 2147483647)
    );
    return () => clearTimeout(timer);
  }, [nextExpiry, now]);

  return (
    <SectionBox title={t('Add-on Scores')}>
      <p>
        {t(
          'These reports include clusters outside the candidate set. Missing or expired scores count as zero. Current scores may differ from the last decision.'
        )}
      </p>
      {members.error && <ResourceErrorNotice error={members.error} resource="ManagedCluster" />}
      {reports.error &&
        !members.error &&
        members.items?.map(m => (
          <div key={m.metadata.uid}>
            {m.metadata.name} ·{' '}
            {reports.error.status === 403 ? t('Access denied') : t('Not verified')}
          </div>
        ))}
      <ResourceListState
        result={{ ...reports, items: rows ?? null }}
        resource="AddOnPlacementScore"
        empty={t('No matching score reports found.')}
      >
        {items => (
          <SimpleTable
            data={items}
            columns={[
              { label: t('Cluster'), getter: row => row.cluster },
              {
                label: 'AddOnPlacementScore',
                getter: row =>
                  !row.report ? (
                    row.resourceName
                  ) : (
                    <CustomResourceLink
                      cluster={hub}
                      crd={crdName(AddOnPlacementScore)}
                      namespace={row.report.metadata.namespace}
                      name={row.resourceName}
                    >
                      {row.resourceName}
                    </CustomResourceLink>
                  ),
              },
              { label: t('Score Name'), datum: 'scoreName' },
              { label: t('Score'), getter: row => row.missing || (row.value ?? t('Missing')) },
              { label: t('Weight'), datum: 'weight' },
              { label: t('Weighted Score'), datum: 'weighted' },
              {
                label: t('Valid Until'),
                getter: row =>
                  row.expired
                    ? t('Expired · {{time}}', { time: row.validUntil })
                    : row.validUntil || '-',
              },
            ]}
          />
        )}
      </ResourceListState>
    </SectionBox>
  );
}

export default function PlacementScores({ placement }: { placement: Placement }) {
  const { t } = useTranslation();
  const policy = placement.jsonData.spec?.prioritizerPolicy;
  const mode = policy?.mode || 'Additive';
  const { builtIns, addOns } = prioritizers(mode, policy?.configurations);
  return (
    <>
      <SectionBox title={t('Prioritizers · {{mode}}', { mode })}>
        <SimpleTable
          data={[
            ...Array.from(builtIns, ([name, weight]) => ({ type: 'BuiltIn', name, weight })),
            ...addOns.map(a => ({
              type: 'AddOn',
              name: a.resourceName + '/' + a.scoreName,
              weight: a.weight,
            })),
          ]}
          emptyMessage={t('No prioritizers configured.')}
          columns={[
            { label: t('Type'), datum: 'type' },
            { label: t('Prioritizer'), datum: 'name' },
            { label: t('Weight'), datum: 'weight' },
          ]}
        />
      </SectionBox>
      {addOns.length > 0 && <ScoreReports hub={placement.cluster} addOns={addOns} />}
    </>
  );
}
