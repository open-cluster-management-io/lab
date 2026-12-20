import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SectionBox, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { objectLink } from '../common/CustomResourceLink';
import { Expandable } from '../common/Expandable';
import { CreateResource } from '../common/ResourceActions';
import { accessLost, ResourceListState, scopedList } from '../common/ResourceState';
import { ReviewAction } from '../common/ReviewAction';
import { SpecEditor } from '../common/SpecEditor';
import { isLiveObject, metadataRequest } from '../common/writes';
import { list, policyGroup } from '../map/resources';
import { AnsibleJob, Policy, PolicyAutomation } from '../resources';

export const automationLabel = policyGroup + '/policyautomation-name';
const rerunAnnotation = policyGroup + '/rerun';
export function automationJobs(automation: PolicyAutomation, jobs: AnsibleJob[]) {
  return jobs
    .filter(
      job =>
        job.cluster === automation.cluster &&
        job.metadata.namespace === automation.metadata.namespace &&
        job.metadata.labels?.[automationLabel] === automation.metadata.name &&
        automation.metadata.uid &&
        job.metadata.ownerReferences?.some(
          ref =>
            ref.controller && ref.kind === 'PolicyAutomation' && ref.uid === automation.metadata.uid
        )
    )
    .map(job => {
      const status = job.jsonData.status;
      const result = status?.ansibleJobResult;
      return {
        job,
        targets: list<string>(job.jsonData.spec?.extra_vars?.target_clusters).filter(
          n => typeof n === 'string'
        ),
        result: result?.status || (result?.failed ? 'Failed' : undefined),
        created: job.metadata.creationTimestamp,
        started: result?.started,
        finished: result?.finished,
      };
    });
}

function JobHistory({ automation }: { automation: PolicyAutomation }) {
  const { t } = useTranslation();
  const jobs = scopedList(
    AnsibleJob.useList({
      clusters: [automation.cluster],
      namespace: automation.metadata.namespace,
      labelSelector: automationLabel + '=' + automation.metadata.name,
    }),
    automation.cluster
  );
  const items = automationJobs(automation, accessLost(jobs.error) ? [] : jobs.items ?? []).sort(
    (a, b) => Date.parse(b.created) - Date.parse(a.created)
  );
  const latest = new Map<string, string>();
  for (const row of items)
    for (const cluster of row.targets)
      if (!latest.has(cluster)) latest.set(cluster, row.job.metadata.uid);

  return (
    <ResourceListState
      result={{ ...jobs, items: jobs.items ? items : null }}
      resource="AnsibleJob"
      empty={t('No retained jobs for this automation.')}
    >
      {rows => (
        <SimpleTable
          data={rows}
          columns={[
            { label: 'AnsibleJob', getter: r => objectLink(r.job) },
            { label: t('Created'), datum: 'created' },
            { label: t('Started'), getter: r => r.started || '-' },
            { label: t('Finished'), getter: r => r.finished || '-' },
            {
              label: t('Target clusters'),
              getter: r =>
                r.targets
                  .map(
                    c =>
                      c +
                      ' · ' +
                      (latest.get(c) === r.job.metadata.uid ? t('Latest job') : t('Earlier job'))
                  )
                  .join(', ') || '-',
            },
            { label: t('Result'), getter: r => r.result || t('Unknown') },
          ]}
        />
      )}
    </ResourceListState>
  );
}

export function Automations({ policy }: { policy: Policy }) {
  const { t } = useTranslation();
  const result = scopedList(
    PolicyAutomation.useList({ clusters: [policy.cluster], namespace: policy.metadata.namespace }),
    policy.cluster
  );
  const items = (accessLost(result.error) ? [] : result.items ?? []).filter(
    a =>
      a.cluster === policy.cluster &&
      a.metadata.namespace === policy.metadata.namespace &&
      a.jsonData.spec?.policyRef === policy.metadata.name
  );
  const violations =
    list(policy.jsonData.status?.status)
      .filter(r => r.compliant === 'NonCompliant')
      .map(r => r.clustername)
      .join(', ') || '-';
  const preview = (draft: Record<string, any>) => (
    <AutomationPreview draft={draft} policy={policy} violations={violations} />
  );
  return (
    <SectionBox title="PolicyAutomation">
      <CreateResource
        type={PolicyAutomation}
        owner={policy}
        initial={{
          policyRef: policy.metadata.name,
          mode: 'disabled',
          automationDef: { name: '', type: 'AnsibleJob', secret: '' },
        }}
        disabled={!!policy.metadata.deletionTimestamp}
        preview={(_, __, ___, draft) => preview(draft)}
      />
      <ResourceListState
        result={{ ...result, items: result.items ? items : null }}
        resource="PolicyAutomation"
        empty={t('No automations for this policy.')}
      >
        {rows => (
          <>
            <p>
              {t('Noncompliant Clusters')} · {violations}
            </p>
            {rows.map(a => {
              const spec = a.jsonData.spec;
              const events = Object.entries<Record<string, string>>(
                a.jsonData.status?.clustersWithEvent ?? {}
              ).map(([cluster, event]) => ({ cluster, ...event }));
              const rerunRequested = a.metadata.annotations?.[rerunAnnotation] === 'true';
              return (
                <div key={a.metadata.uid}>
                  <h4>
                    {objectLink(a)} · {spec.automationDef?.name}
                  </h4>
                  <p>
                    {t('Mode')} · {spec.mode} {spec.eventHook && ' · ' + spec.eventHook}
                    {rerunRequested && <> · {t('Manual rerun requested')}</>}
                    {spec.mode === 'everyEvent' && (
                      <>
                        {' '}
                        · {t('Delay after run (seconds)')} · {spec.delayAfterRunSeconds ?? 0}
                      </>
                    )}
                    {spec.rescanAfter && (
                      <>
                        {' '}
                        · {t('Rescan interval')} · {spec.rescanAfter}
                      </>
                    )}
                  </p>
                  <SpecEditor
                    item={a}
                    preview={preview}
                    disabled={!!a.metadata.deletionTimestamp || !!result.error}
                  />
                  <ReviewAction
                    title={t('Request manual rerun')}
                    disabled={
                      !!result.error ||
                      !!a.metadata.deletionTimestamp ||
                      !!policy.metadata.deletionTimestamp ||
                      rerunRequested
                    }
                    review={() => ({
                      hub: a.cluster,
                      target: [a.kind, a.metadata.namespace, a.metadata.name].join('/'),
                      details: (
                        <>
                          <p>
                            {spec.automationDef?.name} · {t('Noncompliant Clusters')} · {violations}
                          </p>
                          <p>
                            {t(
                              'The controller resolves targets at execution time. A manual job can run even with no reported violations.'
                            )}
                          </p>
                          <JobHistory automation={a} />
                        </>
                      ),
                      guard: () => isLiveObject(policy),
                      buildRequest: () =>
                        metadataRequest(a, 'annotations', rerunAnnotation, 'true'),
                    })}
                  >
                    <p>{t('Review the job and its current targets before requesting a rerun.')}</p>
                  </ReviewAction>
                  {!!events.length && (
                    <SimpleTable
                      data={events}
                      columns={[
                        { label: t('Cluster'), datum: 'cluster' },
                        { label: t('Event time'), getter: r => r.eventTime || '-' },
                        {
                          label: t('Delay ends'),
                          getter: r => {
                            const end = new Date(
                              Date.parse(r.automationStartTime) +
                                (spec.delayAfterRunSeconds ?? 0) * 1000
                            );
                            return spec.mode === 'everyEvent' && Number.isFinite(end.getTime())
                              ? end.toISOString()
                              : spec.mode;
                          },
                        },
                        { label: t('Automation start'), getter: r => r.automationStartTime || '-' },
                      ]}
                    />
                  )}
                  <Expandable title={t('Ansible job history')}>
                    <JobHistory automation={a} />
                  </Expandable>
                </div>
              );
            })}
          </>
        )}
      </ResourceListState>
    </SectionBox>
  );
}

function AutomationPreview({
  draft,
  policy,
  violations,
}: {
  draft: Record<string, any>;
  policy: Policy;
  violations: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      <p>
        Policy · {policy.metadata.namespace}/{draft.policyRef} · {t('Mode')} · {draft.mode} ·{' '}
        {draft.eventHook || 'noncompliant'}
      </p>
      <p>
        AnsibleJob · {draft.automationDef.name} · Secret · {policy.metadata.namespace}/
        {draft.automationDef.secret}
      </p>
      <p>
        {t('Noncompliant Clusters')} ·{' '}
        {draft.policyRef === policy.metadata.name ? violations : t('Not verified')}
      </p>
    </>
  );
}
