import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { useEffect, useState } from 'react';
import { useHeadlampClustersForSpoke } from '../clusters/headlampClustersForSpoke';
import CustomResourceLink, { crdName } from '../common/CustomResourceLink';
import { LiveResource } from '../common/LiveResource';
import { namespaceAllowed } from '../common/namespaces';
import { ResourceErrorNotice } from '../common/ResourceState';
import { discoverResources } from '../map/discovery';
import { apiGroup, list, ResourceType } from '../map/resources';
import { ConfigurationPolicy, OperatorPolicy, Policy } from '../resources';

export function templateDefinitions(policy: Policy, name: string) {
  return list(policy.jsonData.spec?.['policy-templates'])
    .map(r => r.objectDefinition)
    .filter(d => d?.metadata?.name === name);
}

export function Violations({
  policy,
  cluster,
  template,
}: {
  policy: Policy;
  cluster: string;
  template: string;
}) {
  const { t } = useTranslation();
  const connections = useHeadlampClustersForSpoke(policy.cluster, cluster);
  const definitions = templateDefinitions(policy, template);
  if (definitions.length > 1)
    return (
      <p>
        {t('Ambiguous template name')} · {definitions.map(d => d.kind + '/' + template).join(', ')}
      </p>
    );
  const definition = definitions[0];
  const type = definition?.kind === 'OperatorPolicy' ? OperatorPolicy : ConfigurationPolicy;
  if (!connections.length) return <p>{t('No verified spoke connection.')}</p>;
  return (
    <>
      {connections.map(c => {
        const allowed = K8s.cluster.getAllowedNamespaces(c.name);
        if (!namespaceAllowed(allowed, policy.metadata.namespace))
          return (
            <p key={c.name}>
              {c.name} · {t('Outside allowed namespaces')}
            </p>
          );
        return (
          <div key={c.name}>
            {c.name} ·{' '}
            <LiveResource
              cluster={c.name}
              address={{
                group: Policy.apiGroupName,
                kind: 'Policy',
                resource: Policy.apiName,
                name: policy.metadata.name,
                namespace: policy.metadata.namespace,
              }}
            />
            {definition?.kind === type.kind && definition.apiVersion === type.apiVersion && (
              <RelatedObjects
                type={type}
                cluster={c.name}
                namespace={policy.metadata.namespace}
                name={template}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

function OperatorReport({ data }: { data: Record<string, any> }) {
  const { t } = useTranslation();
  const { spec = {}, status = {} } = data;
  const subscription = spec.subscription ?? {};
  const removal = spec.removalBehavior ?? {};
  return (
    <>
      <h4>OperatorPolicy · {status.compliant ?? t('Unknown')}</h4>
      {status.observedGeneration !== undefined &&
        status.observedGeneration !== data.metadata?.generation && (
          <p>{t('Waiting for the saved generation.')}</p>
        )}
      <p>
        Subscription ·{' '}
        {[subscription.namespace, subscription.name].filter(Boolean).join('/') || '-'} ·{' '}
        {subscription.channel || '-'} · {subscription.source || '-'}
      </p>
      <p>
        {spec.complianceType} · {spec.remediationAction} · {t('Upgrade approval')} ·{' '}
        {spec.upgradeApproval || '-'}
      </p>
      <p>
        {t('Allowed versions')} · {list<string>(spec.versions).join(', ') || '-'}
      </p>
      <p>
        {t('Removal behavior')} · OperatorGroup {removal.operatorGroups ?? 'DeleteIfUnused'} ·
        Subscription {removal.subscriptions ?? 'Delete'} · CSV{' '}
        {removal.clusterServiceVersions ?? 'Delete'} · CRD{' '}
        {removal.customResourceDefinitions ?? 'Keep'}
      </p>
      {list(status.conditions).map(c => (
        <div key={c.type}>
          {c.type} · {c.status} · {c.reason} · {c.message}
        </div>
      ))}
      {!!status.overlappingPolicies?.length && (
        <p>
          {t('Overlapping policies')} · {status.overlappingPolicies.join(', ')}
        </p>
      )}
    </>
  );
}

function RelatedObjects({
  type,
  cluster,
  namespace,
  name,
}: {
  type: typeof OperatorPolicy | typeof ConfigurationPolicy;
  cluster: string;
  namespace: string;
  name: string;
}) {
  const { t } = useTranslation();
  const [item, error] = type.useGet(name, namespace, { cluster });
  const [types, setTypes] = useState<ResourceType[]>([]);
  const related = list(item?.jsonData.status?.relatedObjects).filter(
    r => (type === OperatorPolicy || r.compliant !== 'Compliant') && r.object?.metadata?.name
  );
  // Discovery reads every API group, and only links to non-core objects need it.
  const needsTypes = related.some(r => apiGroup(r.object.apiVersion));
  useEffect(() => {
    if (!needsTypes) return;
    const controller = new AbortController();
    discoverResources(cluster, controller.signal)
      .then(result => {
        if (!controller.signal.aborted) setTypes(result.types);
      })
      .catch(() => setTypes([]));
    return () => controller.abort();
  }, [cluster, needsTypes]);
  return (
    <>
      <div>
        <CustomResourceLink cluster={cluster} crd={crdName(type)} name={name} namespace={namespace}>
          {name}
        </CustomResourceLink>
      </div>
      {error ? (
        <ResourceErrorNotice error={error} resource={type.kind} />
      ) : !item ? (
        t('Loading…')
      ) : (
        <>
          {type === OperatorPolicy && <OperatorReport data={item.jsonData} />}
          {related.map(({ object, reason, compliant }, i) => (
            <div key={i}>
              <LiveResource
                cluster={cluster}
                types={types}
                address={{
                  group: apiGroup(object.apiVersion),
                  kind: object.kind,
                  name: object.metadata.name,
                  namespace: object.metadata.namespace,
                }}
              />{' '}
              · {compliant} · {reason}
            </div>
          ))}
        </>
      )}
    </>
  );
}
