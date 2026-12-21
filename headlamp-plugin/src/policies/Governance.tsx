import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Link, SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import { namespaceAllowed } from '../common/namespaces';
import PlacementLink from '../common/PlacementLink';
import { CreateResource, Draft, FieldsEditor, validBinding } from '../common/ResourceActions';
import {
  isResourceListLoading,
  readableItems,
  ResourceErrorNotice,
  scopedList,
  SourceStates,
} from '../common/ResourceState';
import { ReviewAction } from '../common/ReviewAction';
import { SpecEditor } from '../common/SpecEditor';
import { bindingFields, bindingKeys, fieldsRequest, patchRequest } from '../common/writes';
import { clusterGroup, list, policyGroup, rootPolicyLabel } from '../map/resources';
import { useDecisionReports } from '../placements/reports';
import { targetsByPlacement } from '../placements/selection';
import { PlacementBinding, Policy, PolicySet } from '../resources';
import { distribution, enforcementChanges, knownTargets, policyDelta } from './distribution';

export function CreatePolicy() {
  const initial = {
    disabled: true,
    remediationAction: 'inform',
    'policy-templates': [
      {
        objectDefinition: {
          apiVersion: Policy.apiVersion,
          kind: 'ConfigurationPolicy',
          metadata: { name: 'check-namespace' },
          spec: {
            remediationAction: 'inform',
            severity: 'low',
            'object-templates': [
              {
                complianceType: 'musthave',
                objectDefinition: {
                  apiVersion: 'v1',
                  kind: 'Namespace',
                  metadata: { name: 'default' },
                },
              },
            ],
          },
        },
      },
    ],
  };
  return <CreateResource type={Policy} initial={initial} />;
}

export function Remediation({ item, disabled }: { item: Policy; disabled: boolean }) {
  const { t } = useTranslation();
  const current = item.jsonData.spec?.remediationAction?.toLowerCase();
  return (
    <>
      {['inform', 'enforce']
        .filter(mode => mode !== current)
        .map(mode => (
          <ReviewAction
            key={mode}
            title={mode === 'enforce' ? t('Switch to enforce') : t('Switch to inform')}
            destructive={mode === 'enforce'}
            disabled={disabled || !!item.metadata.deletionTimestamp}
            review={() => ({
              hub: item.cluster,
              target: 'Policy/' + item.metadata.namespace + '/' + item.metadata.name,
              details: (
                <>
                  <p>
                    remediationAction · {current || '-'} → {mode}
                  </p>
                  <Alert severity="warning">
                    {t(
                      'Enforcement may change or delete resources. Binding overrides can enforce a policy even in inform mode.'
                    )}
                  </Alert>
                  <PolicyImpact
                    item={item}
                    proposed={{ ...item.jsonData.spec, remediationAction: mode }}
                  />
                  <p>
                    {t('Cluster reports')} ·{' '}
                    {list(item.jsonData.status?.status)
                      .map(r => r.clustername)
                      .join(', ') || '-'}
                  </p>
                </>
              ),
              buildRequest: () => patchRequest(item, '/spec/remediationAction', mode),
            })}
          />
        ))}
    </>
  );
}

export function PolicyImpact({ item, proposed }: { item: Policy; proposed: Draft }) {
  return (
    <Targets
      hub={item.cluster}
      namespace={item.metadata.namespace}
      name={item.metadata.name}
      isSet={false}
      policy={item}
      draft={proposed}
    />
  );
}

function Targets({
  hub,
  namespace,
  name,
  isSet,
  policy,
  draft,
}: {
  hub: string;
  namespace: string;
  name: string;
  isSet: boolean;
  policy?: Policy;
  draft: Draft;
}) {
  const { t } = useTranslation();
  const scope = { clusters: [hub], namespace };
  const bindings = scopedList(PlacementBinding.useList(scope), hub);
  const sets = scopedList(PolicySet.useList(scope), hub);
  const policies = scopedList(Policy.useList({ clusters: policy ? [] : [hub], namespace }), hub);
  const decisions = useDecisionReports(hub, namespace);
  const results = { PolicySet: sets, PlacementBinding: bindings, [decisions.resource]: decisions };
  const allBindings = readableItems(bindings).map(b => ({
    name: b.metadata.name,
    fields: bindingFields(b.jsonData),
  }));
  const allSets = readableItems(sets).map(p => ({ name: p.metadata.name, spec: p.jsonData.spec }));
  const byPlacement = targetsByPlacement(readableItems(decisions), decisions.empty);
  const sources = new Map(
    (policy ? [policy] : readableItems(policies)).map(p => [p.metadata.name, p.jsonData.spec])
  );
  const disabled = new Set([...sources].filter(([, spec]) => spec?.disabled).map(([key]) => key));
  const proposedDisabled = policy ? new Set(draft.disabled ? [name] : []) : disabled;
  const rows = distribution(
    isSet || policy
      ? allBindings
      : [...allBindings.filter(b => b.name !== name), { name, fields: draft }],
    isSet ? [...allSets.filter(p => p.name !== name), { name, spec: draft }] : allSets,
    byPlacement,
    proposedDisabled
  );
  const matches = (row: (typeof rows)[number]) =>
    policy ? row.policy === name : isSet ? row.set === name : row.name === name;
  const subset = rows.filter(matches);
  const previousRows = distribution(allBindings, allSets, byPlacement, disabled);
  const before = previousRows.filter(matches);
  const incomplete = Object.values(results).some(r => !!r.error || isResourceListLoading(r));
  const affected = Array.from(new Set([...before, ...subset].map(r => r.policy)));
  const knownPolicy = (key: string) =>
    sources.has(key) && (!!policy || (!policies.error && !policies.isFetching));
  const unknownTargets = (key: string) => incomplete || !knownTargets(rows, key);
  const changes = affected.map(key => {
    const spec = sources.get(key);
    if (incomplete || !spec || !knownPolicy(key)) return;
    return enforcementChanges(key, previousRows, rows, spec, policy ? draft : spec);
  });
  const changed = changes.flatMap(rows => rows ?? []);
  const delta = incomplete
    ? []
    : affected.filter(knownPolicy).flatMap(policy => policyDelta(policy, previousRows, rows) ?? []);
  return (
    <>
      {isSet &&
        list(draft.exclusions).map((rule, i) => {
          const paths = rows.filter(r => r.set === name && r.policy === rule.policyName);
          const dangling = !list<string>(draft.policies).includes(rule.policyName);
          const unused = incomplete
            ? []
            : list<string>(rule.clusterNames).filter(n =>
                paths.every(p => p.known && !p.excluded.includes(n))
              );
          return (
            (dangling || unused.length > 0) && (
              <p key={i}>
                {rule.policyName} ·{' '}
                {dangling
                  ? t('Not a member of this PolicySet')
                  : t('No current matching target') + ' · ' + unused.join(', ')}
              </p>
            )
          );
        })}
      {policy && !incomplete && <ReconcilePolicy policy={policy} routes={previousRows} />}
      <SourceStates results={results} />
      <p>
        {t(
          'Estimated targets use visible decisions and all bindings in this namespace. Restricted bindings only override existing targets.'
        )}
      </p>
      {(incomplete ||
        [...previousRows, ...rows].some(r => affected.includes(r.policy) && !r.known)) && (
        <Alert severity="warning">
          {t('Some decisions are unavailable. Targets may be incomplete.')}
        </Alert>
      )}
      {!policy && policies.error && (
        <ResourceErrorNotice resource="Policy" error={policies.error} />
      )}
      {changes.some(r => !r) && <p>{t('Effective remediation unknown for some policies.')}</p>}
      {!!changed.length && (
        <Alert severity={changed.some(r => r.to === 'enforce') ? 'warning' : 'info'}>
          <strong>{t('Effective remediation changes')}</strong>
          {changed.map(r => (
            <div key={r.policy + '/' + r.cluster}>
              {r.policy} · {r.cluster} · {t(r.from)} → {t(r.to)}
            </div>
          ))}
        </Alert>
      )}
      {delta
        .filter(r => r.added.length || r.removed.length)
        .map(r => (
          <Alert key={r.policy} severity="warning">
            {r.policy} · +{r.added.length} {r.added.join(', ')} / −{r.removed.length}{' '}
            {r.removed.join(', ')}
          </Alert>
        ))}
      <SimpleTable
        data={subset}
        emptyMessage={t('No matching distribution paths.')}
        columns={[
          {
            label: 'Policy',
            getter: r => (
              <Link
                routeName="ocm-policy-detail"
                params={{ cluster: hub, namespace, name: r.policy }}
              >
                {r.policy}
              </Link>
            ),
          },
          {
            label: 'PlacementBinding',
            getter: r => (
              <Link
                routeName="ocm-placementbinding-detail"
                params={{ cluster: hub, namespace, name: r.name }}
              >
                {r.name + (r.restricted ? ' · restricted' : '')}
              </Link>
            ),
          },
          {
            label: 'Placement',
            getter: r =>
              r.known ? (
                <PlacementLink hub={hub} namespace={namespace} name={r.placement} />
              ) : (
                r.placement + ' · ' + t('Unknown')
              ),
          },
          {
            label: t('Selected Clusters'),
            getter: r => (r.known ? r.selected.join(', ') || '-' : t('Unknown')),
          },
          {
            label: t('Excluded'),
            getter: r => (r.known ? r.excluded.join(', ') || '-' : t('Unknown')),
          },
          {
            label: t('Still distributed by'),
            getter: r =>
              !r.known || !knownPolicy(r.policy) || unknownTargets(r.policy)
                ? t('Unknown')
                : r.retained.map(c => c.name + ' · ' + c.bindings.join(', ')).join(' / ') || '-',
          },
          {
            label: t('Effective targets'),
            getter: r =>
              !knownPolicy(r.policy)
                ? t('Unknown')
                : r.disabled
                ? t('Disabled')
                : unknownTargets(r.policy)
                ? t('Unknown')
                : r.targets.join(', ') || '-',
          },
          {
            label: t('Enforce overrides'),
            getter: r =>
              !r.known || !knownPolicy(r.policy) || unknownTargets(r.policy)
                ? t('Unknown')
                : r.overrides.join(', ') || '-',
          },
        ]}
      />
    </>
  );
}

export function CreateGovernance({ type }: { type: typeof PolicySet | typeof PlacementBinding }) {
  const isSet = type === PolicySet;
  const initial = isSet
    ? { policies: ['example'], exclusions: [] }
    : {
        placementRef: { apiGroup: clusterGroup, kind: 'Placement', name: 'example' },
        subjects: [{ apiGroup: policyGroup, kind: 'Policy', name: 'example' }],
      };
  return (
    <CreateResource
      type={type}
      initial={initial}
      preview={(hub, namespace, name, draft) => (
        <Targets {...{ isSet, hub, namespace, name, draft }} />
      )}
    />
  );
}
export function Governance({
  item,
  disabled,
}: {
  item: PolicySet | PlacementBinding;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const { namespace, name } = item.metadata;
  const isSet = item.kind === 'PolicySet';
  const current = isSet ? item.jsonData.spec : bindingFields(item.jsonData);
  const preview = (draft: Draft) => (
    <Targets {...{ isSet, hub: item.cluster, namespace, name, draft }} />
  );
  return (
    <>
      {isSet ? (
        <SpecEditor item={item} disabled={disabled} preview={preview} />
      ) : (
        <FieldsEditor
          title={t('Edit binding')}
          initial={current}
          disabled={disabled || !!item.metadata.deletionTimestamp}
          review={draft => {
            if (!validBinding(draft))
              throw new Error(t('Check placementRef, subjects and binding fields.'));
            return {
              hub: item.cluster,
              target: 'PlacementBinding/' + namespace + '/' + name,
              details: preview(draft),
              buildRequest: () =>
                fieldsRequest(
                  item,
                  bindingKeys
                    .filter(k => k in draft || k in current)
                    .map(k => ({
                      path: `/${k}` as const,
                      op: k in draft ? 'add' : 'remove',
                      value: draft[k],
                    }))
                ),
            };
          }}
        />
      )}
      {preview(current)}
    </>
  );
}

/** Watches the copies of a root policy that the propagator placed on this hub. */
export function useReplicaPolicies(policy: Policy, namespace?: string[]) {
  const root = policy.metadata.namespace + '.' + policy.metadata.name;
  const copies = scopedList(
    Policy.useList({
      ...(namespace ? { namespace } : {}),
      clusters: [policy.cluster],
      labelSelector: rootPolicyLabel + '=' + root,
    }),
    policy.cluster
  );
  const items =
    copies.items?.filter(
      copy => copy.cluster === policy.cluster && copy.metadata.labels?.[rootPolicyLabel] === root
    ) ?? null;
  return { ...copies, items };
}

function ReconcilePolicy({
  policy,
  routes,
}: {
  policy: Policy;
  routes: ReturnType<typeof distribution>;
}) {
  const { t } = useTranslation();
  const copies = useReplicaPolicies(policy);
  const paths = routes.filter(r => r.policy === policy.metadata.name);
  if (copies.error) return <ResourceErrorNotice error={copies.error} resource="Policy" />;
  if (isResourceListLoading(copies) || copies.isFetching || paths.some(r => !r.known))
    return <p>{t('Selection unknown')}</p>;
  // Every path of a policy shares its targets, which are empty while it is disabled.
  const targets = new Set(paths[0]?.targets);
  const enforced = new Set(paths.flatMap(r => r.overrides));
  const allowed = K8s.cluster.getAllowedNamespaces(policy.cluster);
  const actual = new Map(copies.items.map(p => [p.metadata.namespace, p]));
  return (
    <>
      {[...new Set([...targets, ...actual.keys()])].map(c => {
        const p = actual.get(c);
        const expected = enforced.has(c) ? 'enforce' : policy.jsonData.spec?.remediationAction;
        const mode = p?.jsonData.spec?.remediationAction;
        const issue = !p
          ? namespaceAllowed(allowed, c)
            ? t('Waiting for policy replica')
            : t('Outside allowed namespaces')
          : !targets.has(c)
          ? t('Replica outside current targets')
          : expected && mode && expected.toLowerCase() !== mode.toLowerCase()
          ? expected + ' ≠ ' + mode
          : '';
        return (
          issue && (
            <p key={c}>
              {c} · {issue}
            </p>
          )
        );
      })}
    </>
  );
}
