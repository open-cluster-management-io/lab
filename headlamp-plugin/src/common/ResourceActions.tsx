import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import { Alert, Button, MenuItem, TextField } from '@mui/material';
import { ReactNode, useState } from 'react';
import { PermissionReview } from '../clusters/PermissionReview';
import { useOCMPageConnections } from '../helpers';
import { YamlDiff } from './ChangePreview';
import { ReviewAction, ReviewedAction } from './ReviewAction';
import { kindProblem, readFields, toYaml } from './SpecEditor';
import { bindingKeys, createRequest, deleteRequest, isLiveObject } from './writes';

export function DeleteResource({
  item,
  disabled,
  children,
}: {
  item: KubeObject;
  disabled: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [confirmation, setConfirmation] = useState('');
  const { namespace, name } = item.metadata;
  return (
    <ReviewAction
      title={t('Delete {{kind}}', { kind: item.kind })}
      destructive
      onStart={() => setConfirmation('')}
      disabled={disabled || !!item.metadata.deletionTimestamp}
      review={() => {
        if (confirmation !== name) throw new Error(t('The name does not match.'));
        return {
          hub: item.cluster,
          target: [item.kind, namespace, name].filter(Boolean).join('/'),
          details: (
            <>
              <Alert severity="error">{t('Confirm permanent deletion of this object.')}</Alert>
              {children}
            </>
          ),
          buildRequest: () => deleteRequest(item),
        };
      }}
    >
      <TextField
        label={t('Type {{name}} to confirm deletion', { name })}
        value={confirmation}
        onChange={e => setConfirmation(e.target.value)}
      />
    </ReviewAction>
  );
}

export type Draft = Record<string, any>;
export function FieldsEditor({
  title,
  initial,
  onStart,
  disabled,
  children,
  review,
}: {
  title: string;
  initial: Draft;
  onStart?: () => void;
  disabled?: boolean;
  children?: ReactNode;
  review: (draft: Draft) => ReviewedAction;
}) {
  const { t } = useTranslation();
  const [yaml, setYaml] = useState('');
  const [original, setOriginal] = useState('');
  const latest = original && toYaml(initial);
  const changed = original !== latest;
  return (
    <ReviewAction
      title={title}
      onStart={() => {
        onStart?.();
        const text = toYaml(initial);
        setOriginal(text);
        setYaml(text);
      }}
      disabled={disabled}
      sourceChanged={changed}
      review={() => {
        const draft = readFields(yaml, t);
        const action = review(draft);
        return {
          ...action,
          details: (
            <>
              {action.details}
              <YamlDiff before={original} after={toYaml(draft)} />
              <pre style={{ overflow: 'auto' }}>{toYaml(draft)}</pre>
            </>
          ),
        };
      }}
    >
      {children}
      {changed && (
        <>
          <h4>{t('Changes since editing began')}</h4>
          <YamlDiff before={original} after={latest} />
          <Button onClick={() => setOriginal(latest)}>
            {t('Keep draft and review against latest fields')}
          </Button>
        </>
      )}
      <TextField
        label="YAML"
        multiline
        minRows={7}
        maxRows={20}
        value={yaml}
        onChange={e => setYaml(e.target.value)}
        inputProps={{ spellCheck: false, style: { fontFamily: 'monospace' } }}
      />
    </ReviewAction>
  );
}

interface ResourceType {
  kind: string;
  apiName: string;
  apiVersion: string;
  isNamespaced: boolean;
}
export function CreateResource({
  type,
  initial,
  preview,
  owner,
  disabled,
}: {
  type: ResourceType;
  initial: Draft;
  preview?: (hub: string, namespace: string, name: string, draft: Draft) => ReactNode;
  owner?: KubeObject;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const { clusters = [], label } = useOCMPageConnections();
  const [chosen, setChosen] = useState('');
  const [name, setName] = useState('');
  const [ns, setNs] = useState('');
  const hub = owner?.cluster || (clusters.length === 1 ? clusters[0] : chosen);
  const namespace = owner?.metadata.namespace || owner?.metadata.name || ns;
  return (
    <FieldsEditor
      title={t('Create {{kind}}', { kind: type.kind })}
      onStart={() => {
        setChosen('');
        setNs('');
        setName('');
      }}
      disabled={disabled}
      initial={initial}
      review={draft => {
        if (
          !hub ||
          (!owner && !clusters.includes(hub)) ||
          !name ||
          (type.isNamespaced && !namespace)
        )
          throw new Error(t('Specify the connection, name and required namespace.'));
        const issue = kindProblem(type.kind, draft);
        if (issue) throw new Error(t(issue));
        if (type.kind === 'PolicyAutomation' && owner && draft.policyRef !== owner.metadata.name)
          throw new Error('policyRef · ' + owner.metadata.name);
        if (type.kind === 'PlacementBinding' && !validBinding(draft))
          throw new Error(t('Check placementRef, subjects and binding fields.'));
        return {
          hub,
          target: [type.kind, namespace, name].filter(Boolean).join('/'),
          details: (
            <>
              <Alert severity="warning">
                {t('Check the proposed resource and its distribution scope.')}
              </Alert>
              {type.kind === 'ClusterPermission' && (
                <PermissionReview hub={hub} member={namespace} name={name} spec={draft} />
              )}
              {preview?.(hub, namespace, name, draft)}
            </>
          ),
          guard: owner ? () => isLiveObject(owner) : undefined,
          buildRequest: () => createRequest(type, hub, namespace, name, draft),
        };
      }}
    >
      {!owner && clusters.length > 1 && (
        <TextField select label={t('Hub')} value={chosen} onChange={e => setChosen(e.target.value)}>
          {clusters.map(h => (
            <MenuItem key={h} value={h}>
              {label(h)}
            </MenuItem>
          ))}
        </TextField>
      )}
      {type.isNamespaced && !owner && (
        <TextField
          required
          label={t('Namespace')}
          value={ns}
          onChange={e => setNs(e.target.value.trim())}
        />
      )}
      <TextField
        required
        label={t('Name')}
        value={name}
        onChange={e => setName(e.target.value.trim())}
      />
      <p>
        {type.kind === 'PlacementBinding'
          ? 'placementRef / subjects / bindingOverrides / subFilter'
          : 'spec'}
      </p>
    </FieldsEditor>
  );
}

export function validBinding(draft: Draft) {
  return (
    Object.keys(draft).every(k => bindingKeys.some(field => field === k)) &&
    typeof draft.placementRef?.name === 'string' &&
    !!draft.placementRef.name &&
    Array.isArray(draft.subjects) &&
    draft.subjects.length > 0 &&
    draft.subjects.every((s: Draft) => typeof s?.name === 'string' && !!s.name)
  );
}
