import { K8s, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import { useMemo } from 'react';
import { connectionAllowsNamespace } from '../common/connectionNamespaces';
import { ResourceErrorNotice } from '../common/ResourceState';
import { manifestAddress, manifestStrategy } from '../manifestwork/address';
import { AppliedManifestWork, Manifest, ManifestWork } from '../resources';
import { driftPaths, ignoredPaths } from './declaredFields';
import { appliedIdentity } from './workloads';

type Address = AppliedManifestWork['appliedResources'][number];
interface Props {
  work: ManifestWork;
  applied: AppliedManifestWork;
}

function LiveFields({
  applied,
  manifest,
  address,
  ignored,
  conditional,
  partial,
}: {
  applied: AppliedManifestWork;
  manifest: Manifest;
  address: Address;
  ignored: Set<string>;
  conditional: Set<string>;
  partial: boolean;
}) {
  const { t } = useTranslation();
  const { name, namespace, resource } = address;
  const { apiVersion, kind } = manifest;
  const Resource = useMemo(() => {
    // Preserve the native class in Headlamp's shared cache, but read the declared API version.
    const Native: typeof K8s.cluster.KubeObject<any> = Object.values(
      K8s.ResourceClasses ?? {}
    ).find(
      c => c.kind === kind && c.apiName === resource && [c.apiVersion].flat().includes(apiVersion)
    );
    if (Native && (!Array.isArray(Native.apiVersion) || Native.apiVersion.length === 1))
      return Native;
    return class extends (Native ?? K8s.cluster.KubeObject) {
      static kind = kind;
      static apiName = resource;
      static apiVersion = apiVersion;
      // The native class may have cached all served versions before this view opened.
      static _internalApiEndpoint = undefined;
      static isNamespaced = !!namespace;
    };
  }, [kind, apiVersion, resource, namespace]);
  const [item, error] = Resource.useGet<KubeObject>(name, namespace || undefined, {
    cluster: applied.cluster,
  });
  if (error) return <ResourceErrorNotice resource={kind} error={error} />;
  if (!item) return <>{t('Loading…')}</>;
  const identity = appliedIdentity(address.uid, item.metadata, applied.metadata.uid);
  if (identity === 'replaced') return <>{t('Resource UID changed')}</>;
  if (identity === 'candidate') return <>{t('Address match only')}</>;
  if (item.metadata.deletionTimestamp) return <>{t('Deleting')}</>;
  const paths = driftPaths(manifest, item.jsonData, ignored);
  if (!paths.length)
    return <>{partial ? t('Compared fields match') : t('Declared fields match')}</>;
  // OnSpokeChange participates in the agent's desired hash. A live snapshot cannot tell which side changed.
  const uncertain = paths.filter(path =>
    [...conditional].some(p => path === p || path.startsWith(p + '/') || p.startsWith(path + '/'))
  );
  return (
    <>
      <code>{paths.filter(p => !uncertain.includes(p)).join(' · ')}</code>
      {!!uncertain.length && (
        <p>
          {t('OnSpokeChange differences may be intentional. Check the latest hub change.')}{' '}
          <code>{uncertain.join(' · ')}</code>
        </p>
      )}
    </>
  );
}

function Comparison({ work, applied, manifest }: { manifest: Manifest } & Props) {
  const { t } = useTranslation();
  const { group, matches, plural, target } = manifestAddress(work.jsonData.status, manifest);
  const { namespace, name } = manifest.metadata ?? {};
  if (manifest.kind === 'Secret' || plural === 'secrets') return <>{t('Secret skipped')}</>;
  const strategy = manifestStrategy(work.jsonData.spec, target);
  if (strategy?.type === 'ReadOnly') return <>{strategy.type}</>;
  const unsupported: string[] = [];
  const ignored = ignoredPaths(strategy, 'OnSpokePresent', manifest, unsupported);
  const conditional = ignoredPaths(strategy, 'OnSpokeChange', manifest, unsupported);
  if (!ignored || !conditional)
    return (
      <>
        {t('Unsupported ignore expression')} ·{' '}
        {JSON.stringify(strategy.serverSideApply?.ignoreFields)}
      </>
    );
  const address = applied.appliedResources.find(
    r =>
      matches(r) &&
      r.resource === plural &&
      [group, r.version].filter(Boolean).join('/') === manifest.apiVersion
  );
  const valid = /^[a-z0-9][a-z0-9.-]*$/;
  if (
    !address ||
    !name ||
    !/^[A-Za-z0-9_:.-]+$/.test(name) ||
    name === '.' ||
    name === '..' ||
    ![plural, address.version, ...(namespace ? [namespace] : []), ...(group ? [group] : [])].every(
      v => !!v && valid.test(v)
    )
  )
    return <>{t('No matching applied resource')}</>;
  if (namespace && !connectionAllowsNamespace(applied.cluster, namespace))
    return <>{t('Outside allowed namespaces')}</>;
  return (
    <>
      {strategy?.type === 'CreateOnly' && (
        <strong>{t('CreateOnly · informational differences')} · </strong>
      )}
      {!!unsupported.length && (
        <p>
          {t('Excluded from comparison')} · {unsupported.join(', ')}
        </p>
      )}
      <LiveFields
        applied={applied}
        manifest={manifest}
        address={address}
        conditional={conditional}
        ignored={ignored}
        partial={!!unsupported.length}
      />
    </>
  );
}

export function Drift({ work, applied }: Props) {
  const { t } = useTranslation();
  return (
    <>
      <p>
        {t('Only declared fields are compared. Server defaults and ignored fields are excluded.')}
      </p>
      <SimpleTable
        data={work.manifests}
        columns={[
          {
            label: t('Resource'),
            getter: m =>
              [m.kind, m.metadata?.namespace, m.metadata?.name].filter(Boolean).join('/'),
          },
          {
            label: t('Changed paths'),
            getter: m => <Comparison manifest={m} applied={applied} work={work} />,
          },
        ]}
      />
    </>
  );
}
