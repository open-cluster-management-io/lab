import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Alert, MenuItem, TextField } from '@mui/material';
import { useState } from 'react';
import { ChangePreview } from '../common/ChangePreview';
import { ReviewAction } from '../common/ReviewAction';
import {
  placementRefsProblem,
  readSpec,
  toYaml,
  workDraftProblem,
  yamlProblem,
} from '../common/SpecEditor';
import { gateEnabled, useHubManager } from '../common/useHubManager';
import { createRequest, matchesReviewedSpec } from '../common/writes';
import { useOCMPageConnections } from '../helpers';
import { ManifestWorkReplicaSet, Placement } from '../resources';
import Candidates from './Candidates';
import { placementProblem } from './selection';
export function CreateDistribution({
  placement,
  disabled,
}: {
  placement?: Placement;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const { clusters, label } = useOCMPageConnections();
  const [hub, setHub] = useState('');
  const [ns, setNs] = useState('');
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  function start() {
    setHub(clusters?.length === 1 ? clusters[0] : '');
    setNs('');
    setName('');
    setText(
      toYaml(
        placement
          ? {
              placementRefs: [{ name: placement.metadata.name, rolloutStrategy: { type: 'All' } }],
              manifestWorkTemplate: { workload: { manifests: [] } },
            }
          : { numberOfClusters: 1, clusterSets: [], predicates: [] }
      )
    );
  }
  const resource = placement ? ManifestWorkReplicaSet : Placement;
  const cluster = placement?.cluster || hub;
  const namespace = placement?.metadata.namespace || ns;
  const manager = useHubManager(placement?.cluster);
  const rolloutEnabled = gateEnabled(manager, 'workConfiguration', 'ManifestWorkReplicaSet');
  if (placement && rolloutEnabled === false)
    return <Alert severity="info">{t('ManifestWorkReplicaSet is disabled on this hub.')}</Alert>;
  function review() {
    if (!cluster || !namespace || !name || (!placement && !clusters?.includes(cluster)))
      throw new Error(t('Choose a hub and enter a namespace and name.'));
    let spec;
    try {
      spec = readSpec(text);
    } catch (error) {
      throw new Error(
        yamlProblem(error, t, t('Enter one YAML mapping containing only the fields of spec.'))
      );
    }
    if (!placement) {
      const problem = placementProblem(spec);
      if (problem) throw new Error(t(problem));
    }
    if (placement) {
      const refs = spec.placementRefs;
      const problem =
        placementRefsProblem(refs, t) || workDraftProblem(spec.manifestWorkTemplate, t);
      if (problem)
        throw new Error(
          t('Include this Placement and at least one named manifest.') + ' ' + problem
        );
      if (!refs.some(r => r?.name === placement.metadata.name))
        throw new Error(
          t('Include this Placement and at least one named manifest.') +
            ' ' +
            t('Use unique names within each resource type and namespace and omit generateName.')
        );
    }
    return {
      hub: cluster,
      target: [resource.kind, namespace, name].join('/'),
      details: (
        <>
          <ChangePreview
            kind={resource.kind}
            cluster={cluster}
            namespace={namespace}
            name={name}
            after={spec}
          />
          {!placement && (
            <Candidates
              placement={new Placement({ metadata: { name, namespace }, spec: {} }, cluster)}
              proposed={spec}
              creating
              selected={new Set()}
            />
          )}
          <pre style={{ overflow: 'auto' }}>{toYaml(spec)}</pre>
        </>
      ),
      guard: placement && (() => matchesReviewedSpec(placement)),
      buildRequest: () => createRequest(resource, cluster, namespace, name, spec),
    };
  }
  return (
    <ReviewAction
      title={placement ? t('Create ManifestWorkReplicaSet') : t('Create Placement')}
      onStart={start}
      unavailable={disabled}
      disabled={!!placement?.metadata.deletionTimestamp}
      review={review}
    >
      {placement ? (
        <>
          <strong>
            {label(cluster)} / {namespace} / {placement.metadata.name}
          </strong>
          {rolloutEnabled === undefined && (
            <Alert severity="info">
              {t(
                'Confirm that ManifestWorkReplicaSet is enabled on the hub. Its default depends on the OCM version.'
              )}
            </Alert>
          )}
        </>
      ) : (
        <>
          <TextField select label={t('Hub')} value={hub} onChange={e => setHub(e.target.value)}>
            {clusters?.map(c => (
              <MenuItem key={c} value={c}>
                {label(c)}
              </MenuItem>
            ))}
          </TextField>
          <TextField
            required
            label={t('Namespace')}
            value={ns}
            onChange={e => setNs(e.target.value.trim())}
          />
        </>
      )}
      <TextField
        required
        label={t('Name')}
        value={name}
        onChange={e => setName(e.target.value.trim())}
      />
      <TextField
        label="spec (YAML)"
        value={text}
        onChange={e => setText(e.target.value)}
        multiline
        minRows={10}
        maxRows={24}
        inputProps={{ spellCheck: false, style: { fontFamily: 'monospace' } }}
        helperText={
          placement
            ? t('Replace the empty manifests array with the resources to distribute.')
            : t('Empty selectors allow any cluster in the bound sets.')
        }
      />
    </ReviewAction>
  );
}
