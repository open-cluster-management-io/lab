import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert, Box } from '@mui/material';
import { diffLines } from 'diff';
import { useMemo } from 'react';
import { readOnlyManifest } from '../manifestwork/address';
import { DeletionImpact } from '../manifestwork/DeletionImpact';
import { RelatedPermissions } from '../manifestwork/Executor';
import { Preflight } from '../manifestwork/Preflight';
import { WorkSettings } from '../manifestwork/WorkSettings';
import { createdByReplicaSet, workPlacementLabel } from '../manifestworkreplicaset/owner';
import { RolloutPreview } from '../manifestworkreplicaset/Rollout';
import { apiGroup, list } from '../map/resources';
import { useDecisionReports } from '../placements/reports';
import { targetsByPlacement } from '../placements/selection';
import { Manifest, ManifestWork } from '../resources';
import { Expandable } from './Expandable';
import {
  isResourceListLoading,
  readableItems,
  ResourceErrorNotice,
  scopedList,
} from './ResourceState';

export function YamlDiff({ before, after }: { before: string; after: string }) {
  const { t } = useTranslation();
  const lines = useMemo(
    () => diffLines(before, after, { timeout: 100, maxEditLength: 2000 }),
    [before, after]
  );
  if (!lines)
    return (
      <>
        <Alert severity="info">
          {t('Large change. Compare the current and proposed YAML below.')}
        </Alert>
        <strong>{t('Before')}</strong>
        <Box component="pre" sx={{ overflow: 'auto', maxHeight: 360 }}>
          {before}
        </Box>
        <strong>{t('After')}</strong>
        <Box component="pre" sx={{ overflow: 'auto', maxHeight: 360 }}>
          {after}
        </Box>
      </>
    );
  return (
    <Box component="pre" sx={{ overflow: 'auto', maxHeight: 360 }}>
      {lines.map((part, i) => {
        const prefix = part.added ? '+ ' : part.removed ? '- ' : '  ';
        return (
          <Box
            key={i}
            component="span"
            display="block"
            color={part.added ? 'success.main' : part.removed ? 'error.main' : 'text.secondary'}
          >
            {part.value
              .replace(/\n$/, '')
              .split('\n')
              .map(line => prefix + line)
              .join('\n')}
          </Box>
        );
      })}
    </Box>
  );
}

function manifestName(m: Manifest) {
  return [
    apiGroup(m.apiVersion) || 'core',
    m.kind,
    m.metadata?.namespace || '-',
    m.metadata?.name,
  ].join('/');
}

export function manifestChanges(
  before?: Record<string, any>,
  after?: Record<string, any>,
  status?: Record<string, any>
) {
  const old = new Map(list<Manifest>(before?.workload?.manifests).map(m => [manifestName(m), m]));
  const next = new Set(list<Manifest>(after?.workload?.manifests).map(manifestName));
  const removed: string[] = [];
  const readOnly: string[] = [];
  for (const [name, m] of old) {
    if (next.has(name)) continue;
    if (readOnlyManifest(m, before, status)) readOnly.push(name);
    else removed.push(name);
  }
  return { added: [...next].filter(n => !old.has(n)), removed, readOnly };
}

function placementNames(spec?: Record<string, any>): string[] {
  return list(spec?.placementRefs)
    .map(r => r.name)
    .filter(name => typeof name === 'string');
}

function PlacementTargets({
  name,
  previous,
  cluster,
  namespace,
  draft,
  before,
  after,
}: {
  cluster: string;
  namespace: string;
  draft: Record<string, any>;
  name: string;
  previous?: Record<string, any>;
  before: string[];
  after: string[];
}) {
  const { t } = useTranslation();
  const decisions = useDecisionReports(cluster, namespace);
  if (decisions.error)
    return <ResourceErrorNotice resource={decisions.resource} error={decisions.error} />;
  if (isResourceListLoading(decisions)) return <p>{t('Loading…')}</p>;
  const byPlacement = targetsByPlacement(readableItems(decisions), decisions.empty);
  const missing = [...new Set([...before, ...after])].filter(n => !byPlacement.has(n));
  if (missing.length)
    return (
      <Alert severity="warning">
        {missing.map(name => (
          <div key={name}>
            {name} ·{' '}
            {decisions.placements?.some(
              p => p.metadata.name === name && !p.metadata.deletionTimestamp
            )
              ? t('No visible decisions')
              : t('Placement not visible')}
          </div>
        ))}
      </Alert>
    );
  const targets = (names: string[]) => new Set(names.flatMap(name => [...byPlacement.get(name)]));
  const next = targets(after);
  const routes = (names: string[], member: string) =>
    names.filter(n => byPlacement.get(n)?.has(member)).join(', ');
  const transfers = [...next].filter(
    c => routes(before, c) && routes(before, c) !== routes(after, c)
  );
  const removed = [...targets(before)].filter(n => !next.has(n));
  return (
    <>
      <div>
        {t('Targets from current decisions')} · {[...next].sort().join(', ') || '-'}
      </div>
      {transfers.map(c => (
        <p key={c}>
          {t('Distribution source changed')} · {c} · {routes(before, c)} → {routes(after, c)} ·{' '}
          {t('Check retained Works')}
        </p>
      ))}
      {!!transfers.length && (
        <Expandable title={t('Check retained Works')}>
          <TransferWorks hub={cluster} owner={name} namespace={namespace} members={transfers} />
        </Expandable>
      )}
      <RolloutPreview draft={draft} decisions={decisions.items} placements={decisions.placements} />
      <Expandable title={t('Check spoke APIs')}>
        {[...next].map(c => (
          <Expandable key={c} title={c}>
            <Preflight hub={cluster} member={c} spec={draft.manifestWorkTemplate} />
            {previous && (
              <ExecutorComparison
                cluster={cluster}
                namespace={c}
                old={previous}
                next={draft.manifestWorkTemplate}
              />
            )}
          </Expandable>
        ))}
      </Expandable>
      {!!removed.length && (
        <Alert severity="warning">
          {t('Leaving distribution')} · {removed.join(', ')}
        </Alert>
      )}
    </>
  );
}

export function ChangePreview({
  kind,
  cluster,
  namespace,
  name,
  before,
  after,
  status,
  currentTargets,
}: {
  kind: string;
  cluster: string;
  namespace: string;
  name: string;
  before?: Record<string, any>;
  after: Record<string, any>;
  status?: Record<string, any>;
  currentTargets?: string[];
}) {
  const { t } = useTranslation();
  const multi = kind === 'ManifestWorkReplicaSet';
  if (kind === 'Placement' || kind === 'Policy')
    return (
      <>
        {currentTargets && (
          <div>
            {t('Currently selected')} · {currentTargets.join(', ') || '-'}
          </div>
        )}
        <Alert severity="warning">
          {t('The hub determines the final target clusters after reconciliation.')}
        </Alert>
      </>
    );
  if (!multi && kind !== 'ManifestWork') return null;
  const removedRefs = multi
    ? placementNames(before).filter(p => !placementNames(after).includes(p))
    : [];
  const spec = multi ? after.manifestWorkTemplate : after;
  const old = multi ? before?.manifestWorkTemplate : before;
  const prior = new Map(
    list<Manifest>(old?.workload?.manifests).map(m => [manifestName(m), m.apiVersion])
  );
  const actor = (s: Record<string, any>) => {
    const a = s?.executor?.subject?.serviceAccount;
    return a ? [a.namespace, a.name].join('/') : t('Work agent');
  };
  const strategies = (s: Record<string, any>) =>
    new Map(
      list(s?.manifestConfigs).map(c => {
        const id = c.resourceIdentifier ?? {};
        return [
          [id.group, id.resource, id.namespace, id.name].filter(Boolean).join('/'),
          (c.updateStrategy?.type || 'Update') +
            (c.updateStrategy?.serverSideApply?.force ? ' + force' : ''),
        ];
      })
    );
  const previous = strategies(old);
  const updated = strategies(spec);
  const changes = manifestChanges(old, spec, multi ? undefined : status);
  return (
    <>
      {multi ? (
        <>
          <PlacementTargets
            name={name}
            previous={old}
            cluster={cluster}
            namespace={namespace}
            draft={after}
            before={placementNames(before)}
            after={placementNames(after)}
          />
          {!!removedRefs.length && (
            <DeletionImpact
              hub={cluster}
              removal={{ namespace, owners: [name], placements: removedRefs }}
            />
          )}
          <p>{t('The hub determines the final target clusters after reconciliation.')}</p>
        </>
      ) : (
        <div>
          {t('Target Cluster')} · {namespace} / {name}
        </div>
      )}
      {!!changes.added.length && (
        <div>
          {t('Added manifests')} · {changes.added.join(', ')}
        </div>
      )}
      {!!changes.readOnly.length && (
        <p>
          {t('Read-only resource')} · {changes.readOnly.join(', ')}
        </p>
      )}
      {!!changes.removed.length && (
        <Alert severity="warning">
          {t('Removed manifests may delete managed resources.')} {changes.removed.join(', ')}
        </Alert>
      )}
      {!multi && (
        <Expandable title={t('Check spoke APIs')}>
          <Preflight hub={cluster} member={namespace} spec={spec} />
        </Expandable>
      )}
      {list<Manifest>(spec.workload?.manifests).map(m => {
        const key = manifestName(m);
        return (
          prior.has(key) &&
          prior.get(key) !== m.apiVersion && (
            <p key={key}>
              {key} · {prior.get(key)} → {m.apiVersion}
            </p>
          )
        );
      })}
      {old && actor(old) !== actor(spec) && (
        <Alert severity="warning">
          {t('Executor')} · {actor(old)} → {actor(spec)}
          {!multi && (
            <ExecutorComparison cluster={cluster} namespace={namespace} old={old} next={spec} />
          )}
        </Alert>
      )}
      {old &&
        [...new Set([...previous.keys(), ...updated.keys()])].map(k => {
          const a = previous.get(k) || 'Update';
          const b = updated.get(k) || 'Update';
          return (
            a !== b && (
              <Alert key={k} severity="warning">
                {k} · {a} → {b}
              </Alert>
            )
          );
        })}
      <WorkSettings spec={spec} />
    </>
  );
}

function ExecutorComparison({
  cluster,
  namespace,
  old,
  next,
}: {
  cluster: string;
  namespace: string;
  old: Record<string, any>;
  next: Record<string, any>;
}) {
  const { t } = useTranslation();
  const accounts = [old, next].map(s => s?.executor?.subject?.serviceAccount);
  const identity = (account: Record<string, string>) =>
    account && [account.namespace, account.name].join('/');
  if (identity(accounts[0]) === identity(accounts[1])) return null;
  return (
    <Expandable title={t('Compare executor permissions')}>
      {accounts.map(
        (account, i) =>
          account && (
            <div key={i}>
              <strong>{identity(account)}</strong>
              <RelatedPermissions work={{ cluster, metadata: { namespace } }} account={account} />
            </div>
          )
      )}
    </Expandable>
  );
}
function TransferWorks({
  hub,
  owner,
  namespace,
  members,
}: {
  hub: string;
  owner: string;
  namespace: string;
  members: string[];
}) {
  const { t } = useTranslation();
  const result = scopedList(ManifestWork.useList({ clusters: [hub], namespace: members }), hub);
  if (result.error) return <ResourceErrorNotice error={result.error} resource="ManifestWork" />;
  if (!result.items || result.isFetching) return <>{t('Loading…')}</>;
  const found = result.items.filter(
    w => createdByReplicaSet(w, namespace, owner) && members.includes(w.metadata.namespace)
  );
  return (
    <>
      {found.length
        ? found.map(w => (
            <p key={w.metadata.uid}>
              <Link kubeObject={w}>
                {w.metadata.namespace}/{w.metadata.name}
              </Link>{' '}
              · {w.metadata.labels?.[workPlacementLabel] || t('Work placement unknown')} ·{' '}
              {w.metadata.deletionTimestamp ? t('Deleting') : t('Potentially affected')}
            </p>
          ))
        : t('No visible works remain for this replica set.')}
    </>
  );
}
