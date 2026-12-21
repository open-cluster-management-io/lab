import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Alert, MenuItem, Stack, TextField } from '@mui/material';
import { useState } from 'react';
import { ReviewAction } from '../common/ReviewAction';
import { readFields, SpecEditor, toYaml } from '../common/SpecEditor';
import { createRequest, deleteRequest, isLiveObject, matchesReviewedSpec } from '../common/writes';
import { list } from '../map/resources';
import { ClusterManagementAddOn, ManagedCluster, ManagedClusterAddOn } from '../resources';
import { dependencyCycle, DependentAddOns } from './Lifecycle';

export function InstallAddOn({
  cluster,
  definitions,
  installed,
  unavailable,
}: {
  cluster: ManagedCluster;
  definitions: ClusterManagementAddOn[];
  installed: ManagedClusterAddOn[];
  unavailable?: boolean;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [config, setConfig] = useState('');
  const choices = definitions.filter(
    a =>
      a.cluster === cluster.cluster &&
      a.installStrategy === 'Manual' &&
      !a.metadata.deletionTimestamp &&
      !installed.some(i => i.metadata.name === a.metadata.name)
  );
  return (
    <ReviewAction
      title={t('Install add-on')}
      unavailable={unavailable}
      disabled={!choices.length || !!cluster.metadata.deletionTimestamp}
      review={() => {
        const addon = choices.find(a => a.metadata.name === name);
        if (!addon) throw new Error(t('Choose a manual add-on.'));
        const namespace = cluster.metadata.name;
        const draft = config.trim() ? readFields(config, t) : {};
        if (
          Object.keys(draft).some(k => k !== 'configs') ||
          (draft.configs !== undefined &&
            (!Array.isArray(draft.configs) ||
              draft.configs.some(
                r => ![r?.resource, r?.name].every(v => typeof v === 'string' && v.trim())
              )))
        )
          throw new Error(t('Provide configs with resource and name.'));
        const dependencies = list(addon.jsonData?.spec?.dependencies);
        const cycle = dependencyCycle(name, definitions);
        return {
          hub: cluster.cluster,
          target: ['ManagedClusterAddOn', namespace, name].join('/'),
          details: (
            <Alert severity="warning">
              {config.trim() ? (
                <pre>{toYaml(draft)}</pre>
              ) : (
                t('Install this add-on with its default configuration on the selected cluster.')
              )}
              {cycle && (
                <p>
                  {namespace} · {t('Dependency cycle')} · {cycle.join(' → ')}
                </p>
              )}
              {dependencies.map(d => {
                const found = installed.find(
                  i => i.metadata.name === d.name && !i.metadata.deletionTimestamp
                );
                const available = list(found?.jsonData.status?.conditions).find(
                  c => c.type === 'Available'
                );
                return (
                  <p key={d.name}>
                    {d.name} · {d.type === 'Optional' ? t('Optional') : t('Required')} ·{' '}
                    {!found
                      ? t('Missing')
                      : available?.status === 'True'
                      ? t('Available')
                      : available?.status === 'False'
                      ? t('Unavailable')
                      : t('Unknown')}
                  </p>
                );
              })}
            </Alert>
          ),
          guard: async () =>
            (await Promise.all([isLiveObject(cluster), matchesReviewedSpec(addon)])).every(Boolean),
          buildRequest: () =>
            createRequest(ManagedClusterAddOn, cluster.cluster, namespace, name, draft),
        };
      }}
    >
      <TextField
        select
        label={t('Add-on')}
        value={name}
        onChange={e => {
          setName(e.target.value);
          setConfig('');
        }}
      >
        {choices.map(a => (
          <MenuItem key={a.metadata.name} value={a.metadata.name}>
            {a.metadata.name}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        multiline
        label={t('Initial configuration references (YAML)')}
        placeholder="configs: []"
        value={config}
        onChange={e => setConfig(e.target.value)}
      />
    </ReviewAction>
  );
}

export function InstallationActions({
  definition,
  item,
  disabled,
}: {
  definition: ClusterManagementAddOn;
  item: ManagedClusterAddOn;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  if (
    definition.installStrategy !== 'Manual' ||
    item.metadata.ownerReferences?.some(
      r =>
        r.controller && (r.kind !== 'ClusterManagementAddOn' || r.uid !== definition.metadata.uid)
    )
  )
    return <>{t('Controller managed')}</>;
  const guard = () => matchesReviewedSpec(definition);
  return (
    <Stack spacing={1}>
      <SpecEditor item={item} disabled={disabled} guard={guard} />
      <ReviewAction
        title={t('Uninstall')}
        destructive
        unavailable={disabled}
        disabled={!!item.metadata.deletionTimestamp}
        review={() => ({
          hub: item.cluster,
          target: ['ManagedClusterAddOn', item.metadata.namespace, item.metadata.name].join('/'),
          details: (
            <>
              <Alert severity="warning">
                {t('Uninstalling removes the agent and can interrupt dependent add-ons.')}
              </Alert>
              <DependentAddOns
                hub={item.cluster}
                name={item.metadata.name}
                clusters={[item.metadata.namespace]}
              />
            </>
          ),
          guard,
          buildRequest: () => deleteRequest(item),
        })}
      />
    </Stack>
  );
}
