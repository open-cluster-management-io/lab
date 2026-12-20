import { ApiProxy, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { useEffect, useState } from 'react';
import { useHeadlampClustersForSpoke } from '../clusters/headlampClustersForSpoke';
import { Expandable } from '../common/Expandable';
import { apiGroup, list } from '../map/resources';
import type { Manifest } from '../resources';
import { manifestAddress, manifestStrategy } from './address';

function VersionCheck({
  cluster,
  version,
  spec,
}: {
  cluster: string;
  version: string;
  spec: Record<string, any>;
}) {
  const { t } = useTranslation();
  const [data, setData] = useState<Record<string, any>[] | string>();
  useEffect(() => {
    const controller = new AbortController();
    const group = apiGroup(version);
    if (!/^(?:[a-z0-9][a-z0-9.-]*\/)?[a-z0-9]+$/.test(version)) {
      setData('Unknown');
      return;
    }
    ApiProxy.clusterRequest((group ? '/apis/' : '/api/') + version, {
      cluster,
      signal: controller.signal,
      autoLogoutOnAuthError: false,
    })
      .then(result => {
        if (!controller.signal.aborted)
          setData(Array.isArray(result?.resources) ? result.resources : 'Unknown');
      })
      .catch(e => {
        if (!controller.signal.aborted)
          setData(e?.status === 404 ? 'API not served' : 'Could not check API');
      });
    return () => controller.abort();
  }, [cluster, version]);
  if (!Array.isArray(data))
    return (
      <p>
        {cluster} · {version} · {data ? t(data) : t('Loading…')}
      </p>
    );
  const declared = list<Manifest>(spec.workload.manifests).filter(m => m.apiVersion === version);
  return (
    <>
      {declared.map(m => {
        const r = data.find(v => v.kind === m.kind && !v.name?.includes('/'));
        const ids = list(spec.manifestConfigs)
          .map(c => c.resourceIdentifier)
          .concat(list(spec.deleteOption?.selectivelyOrphans?.orphaningRules));
        const { matches, target } = manifestAddress(undefined, m);
        const configured = ids.filter(id => id && matches(id));
        const applies = (id: Record<string, string>) =>
          configured.includes(id) && r?.name === id.resource;
        const strategy = r && manifestStrategy(spec, { ...target, resource: r.name });
        const retained =
          r &&
          (spec.deleteOption?.propagationPolicy === 'Orphan' ||
            (spec.deleteOption?.propagationPolicy === 'SelectivelyOrphan' &&
              list(spec.deleteOption.selectivelyOrphans?.orphaningRules).some(applies)));
        const state = !r
          ? t('API not served')
          : !!r.namespaced !== !!m.metadata.namespace
          ? t('Namespace scope mismatch')
          : configured.some(
              id =>
                id.resource !== r.name &&
                !data.some(
                  v =>
                    v.name === id.resource &&
                    declared.some(
                      other =>
                        other.kind === v.kind && manifestAddress(undefined, other).matches(id)
                    )
                )
            )
          ? t('Check configuration target')
          : t('API served');
        return (
          <p key={[m.kind, m.metadata.namespace, m.metadata.name].join('/')}>
            {cluster} · {version} · {r?.name || m.kind} / {m.metadata.name} · {state}
            {r && (
              <>
                {' '}
                · {strategy?.type || 'Update'} {retained && ' · ' + t('Retained by policy')}
              </>
            )}
          </p>
        );
      })}
    </>
  );
}
export function Preflight({
  hub,
  member,
  spec,
}: {
  hub: string;
  member: string;
  spec: Record<string, any>;
}) {
  const { t } = useTranslation();
  const connections = useHeadlampClustersForSpoke(hub, member);
  const versions = [...new Set(list(spec.workload.manifests).map(m => m.apiVersion as string))];
  return (
    <div>
      <strong>{member}</strong>
      {!connections.length
        ? t('No verified spoke connection.')
        : connections.map(c => (
            <Expandable key={c.name} title={c.name}>
              {versions.map(version => (
                <VersionCheck key={version} cluster={c.name} version={version} spec={spec} />
              ))}
            </Expandable>
          ))}
    </div>
  );
}
