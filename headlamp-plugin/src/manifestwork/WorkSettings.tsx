import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Expandable } from '../common/Expandable';
import { list } from '../map/resources';
import { configTargets } from './address';
import { currentManifests } from './status';

function address(id: Record<string, string> = {}) {
  return [[id.resource, id.group].filter(Boolean).join('.'), id.namespace, id.name]
    .filter(Boolean)
    .join('/');
}
function details(rules: unknown, summary: string) {
  if (!list(rules).length) return '-';
  return (
    <Expandable title={summary}>
      <pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(rules, null, 2)}</pre>
    </Expandable>
  );
}
export function WorkSettings({
  spec,
  work,
}: {
  spec?: Record<string, any>;
  work?: Record<string, any>;
}) {
  const { t } = useTranslation();
  const executor = spec?.executor?.subject?.serviceAccount;
  const deletion = spec?.deleteOption;
  const reports = work ? currentManifests(work) : [];
  const reportsByAddress = new Map(reports.map(m => [address(m.resourceMeta), m]));
  const configs = list(spec?.manifestConfigs);

  function reportedRules(r: Record<string, any>) {
    const matches = list(work.status?.resourceStatus?.manifests).filter(
      m => m.resourceMeta && configTargets(r.resourceIdentifier, m.resourceMeta)
    );
    return (matches.length ? matches : [undefined]).map(original => {
      const row = original && reportsByAddress.get(address(original.resourceMeta));
      const earlier = (type: string) =>
        list(original?.conditions).some(
          c =>
            c.type === type &&
            c.observedGeneration &&
            c.observedGeneration !== work.metadata.generation
        );
      const stale = !row && !!original;

      const synced = row?.conditions.find(c => c.type === 'StatusFeedbackSynced');
      const values = list(row?.statusFeedback?.values);
      const keys = list(r.feedbackRules).flatMap(rule => list(rule.jsonPaths).map(p => p.name));
      return (
        <div key={address(original?.resourceMeta)}>
          {matches.length > 1 && <strong>{address(original.resourceMeta)}</strong>}
          {stale && t('Waiting for the saved generation.')}
          {synced && (
            <div>
              {synced.type} · {synced.status} · {synced.reason}
            </div>
          )}
          {[...new Set([...keys, ...values.map(v => v.name)])].map(name => (
            <div key={name}>
              {name} ·{' '}
              {stale || (!synced && earlier('StatusFeedbackSynced'))
                ? t('Earlier generation')
                : synced?.status === 'False'
                ? t('Feedback sync failed')
                : values.some(v => v.name === name)
                ? t('Reported')
                : t('Missing')}
            </div>
          ))}
          {list(r.conditionRules).map((rule, i) => {
            const c = row?.conditions.find(c => c.type === rule.condition);
            return (
              <div key={i}>
                {rule.condition} ·{' '}
                {c?.status ||
                  (stale || earlier(rule.condition) ? t('Earlier generation') : t('Pending'))}{' '}
                · {c?.reason} {c?.message}
              </div>
            );
          })}
        </div>
      );
    });
  }

  return (
    <>
      <p>
        {t('Executor')} ·{' '}
        {executor ? 'ServiceAccount ' + executor.namespace + '/' + executor.name : t('Work agent')}
        {' · '}
        {t('Work deletion')} · {deletion?.propagationPolicy ?? 'Foreground'}
        {deletion?.ttlSecondsAfterFinished !== undefined &&
          ' · TTL ' + deletion.ttlSecondsAfterFinished + 's'}
      </p>
      {deletion?.propagationPolicy === 'SelectivelyOrphan' && (
        <p>
          {t('Retained resources')} ·{' '}
          {list(deletion.selectivelyOrphans?.orphaningRules).map(address).join(', ')}
        </p>
      )}
      <p>{t('Resources without an explicit strategy use Update.')}</p>
      {!!configs.length && (
        <SimpleTable
          data={configs}
          columns={[
            ...(work
              ? [
                  {
                    label: t('Reported rules'),
                    getter: reportedRules,
                  },
                ]
              : []),
            { label: t('Resource'), getter: r => address(r.resourceIdentifier) },
            { label: t('Update strategy'), getter: r => r.updateStrategy?.type || 'Update' },
            {
              label: t('Field manager'),
              getter: r =>
                r.updateStrategy?.type === 'ServerSideApply'
                  ? (r.updateStrategy.serverSideApply?.fieldManager || 'work-agent') +
                    (r.updateStrategy.serverSideApply?.force ? ' · ' + t('Force conflicts') : '')
                  : '-',
            },
            {
              label: t('Ignored fields'),
              getter: r =>
                details(
                  r.updateStrategy?.serverSideApply?.ignoreFields,
                  'JSONPath / JSON Pointer / jq'
                ),
            },
            {
              label: t('Feedback'),
              getter: r =>
                details(
                  r.feedbackRules,
                  [r.feedbackScrapeType, ...list(r.feedbackRules).map(f => f.type)]
                    .filter(Boolean)
                    .join(', ')
                ),
            },
            {
              label: t('Conditions'),
              getter: r =>
                details(
                  r.conditionRules,
                  list(r.conditionRules)
                    .map(c => c.condition + ' · ' + c.type)
                    .join(', ')
                ),
            },
          ]}
        />
      )}
    </>
  );
}
