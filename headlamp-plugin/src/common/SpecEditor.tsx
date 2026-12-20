import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { ReactNode, useMemo, useState } from 'react';
import { parseAllDocuments, Schema, stringify } from 'yaml';
import { validInstallStrategy } from '../addons/configuration';
import { PermissionReview } from '../clusters/PermissionReview';
import { permissionDraftProblem } from '../clusters/permissionStatus';
import { useOCMPageConnections } from '../helpers';
import { configTargets, manifestAddress } from '../manifestwork/address';
import { apiGroup, delegatedScheduling, list, workGroup } from '../map/resources';
import { placementProblem } from '../placements/selection';
import { ManagedCluster, ManifestWork } from '../resources';
import { ChangePreview, YamlDiff } from './ChangePreview';
import { DryRun } from './DryRun';
import { Expandable } from './Expandable';
import { Receipt, receipt, Saved } from './Progress';
import { useWriteAction } from './useWriteAction';
import { createRequest, isLiveObject, patchRequest, sendHubRequest } from './writes';

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

class UnsafeYamlNumber extends Error {}

/** The message for YAML that could not be read. A number that cannot be sent has its own. */
export function yamlProblem(error: unknown, t: (key: string) => string, fallback: string) {
  return error instanceof UnsafeYamlNumber
    ? t('A number cannot be sent accurately. Check for infinities, NaN or large integers.')
    : fallback;
}

// Kubernetes reads legacy octal modes and boolean scalars. Keep timestamps and times as strings.
const kubernetesScalars = new Schema({ schema: 'yaml-1.1' }).tags.filter(
  tag => tag.format === 'OCT' || tag.tag === 'tag:yaml.org,2002:bool'
);

export function toYaml(value: unknown) {
  return stringify(value, { compat: 'yaml-1.1' });
}

function parseYaml(text: string) {
  return parseAllDocuments(text, {
    stringKeys: true,
    resolveKnownTags: false,
    customTags: tags => [...kubernetesScalars, ...tags],
  }).map(doc => {
    if (doc.errors.length || doc.warnings.length) throw new Error('Invalid YAML');
    return doc.toJS({
      maxAliasCount: 0,
      reviver(_key, value) {
        // JSON would turn .inf and .nan into null or send a rounded integer.
        if (
          typeof value === 'number' &&
          (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
        )
          throw new UnsafeYamlNumber();
        return value;
      },
    });
  });
}

export function readSpec(text: string) {
  const objects = parseYaml(text);
  if (
    objects.length !== 1 ||
    !isObject(objects[0]) ||
    ['apiVersion', 'kind', 'metadata', 'spec', 'status'].some(key => key in objects[0])
  )
    throw new Error('Expected a spec');
  return objects[0];
}

export function readFields(text: string, t: (key: string) => string) {
  try {
    return readSpec(text);
  } catch (error) {
    throw new Error(yamlProblem(error, t, t('Enter one valid YAML mapping.')));
  }
}

function isNamedManifest(item: unknown) {
  return (
    isObject(item) &&
    typeof item.apiVersion === 'string' &&
    !!item.apiVersion.trim() &&
    typeof item.kind === 'string' &&
    !!item.kind.trim() &&
    isObject(item.metadata) &&
    typeof item.metadata.name === 'string' &&
    !!item.metadata.name.trim() &&
    item.metadata.name.trim() === item.metadata.name &&
    !item.metadata.generateName &&
    (item.metadata.namespace === undefined || typeof item.metadata.namespace === 'string')
  );
}

// Validate the fields used by the preview before passing the draft to React or the hub.
export function workDraftProblem(spec: Record<string, any>, t: (key: string) => string) {
  const manifests = spec?.workload?.manifests;
  if (!Array.isArray(manifests) || !manifests.length)
    return (
      'workload.manifests · ' +
      t(
        'Provide at least one manifest. Use unique names within each resource type and namespace and omit generateName.'
      )
    );
  const seen = new Map<string, number>();
  for (const [i, m] of manifests.entries()) {
    const path = 'workload.manifests[' + i + '] · ' + t('Document') + ' ' + (i + 1);
    if (!isNamedManifest(m))
      return path + ' · ' + t('Check apiVersion, kind and metadata.name. Omit generateName.');
    const key = [apiGroup(m.apiVersion), m.kind, m.metadata.namespace || '', m.metadata.name].join(
      '/'
    );
    if (seen.has(key))
      return (
        path +
        ' / workload.manifests[' +
        seen.get(key) +
        '] · ' +
        key +
        ' · ' +
        t('Duplicate resource across documents or API versions')
      );
    seen.set(key, i);
  }
  if (spec.executor !== undefined) {
    const subject = spec.executor?.subject;
    const account = subject?.serviceAccount;
    if (
      subject?.type !== 'ServiceAccount' ||
      ![account?.namespace, account?.name].every(v => typeof v === 'string' && v.trim())
    )
      return 'executor.subject.serviceAccount · namespace / name';
  }
  const policy = spec.deleteOption?.propagationPolicy;
  if (
    (spec.deleteOption !== undefined && !isObject(spec.deleteOption)) ||
    (policy !== undefined && !['Foreground', 'Orphan', 'SelectivelyOrphan'].includes(policy))
  )
    return 'deleteOption.propagationPolicy · Foreground / Orphan / SelectivelyOrphan';
  const rules = spec.deleteOption?.selectivelyOrphans?.orphaningRules;
  if (policy === 'SelectivelyOrphan' && (!Array.isArray(rules) || !rules.length))
    return 'deleteOption.selectivelyOrphans.orphaningRules · ' + t('No matching retention rule');
  const configs = spec.manifestConfigs === undefined ? [] : spec.manifestConfigs;
  if (!Array.isArray(configs)) return 'manifestConfigs';
  const configRows = new Map<string, number>();
  const identifiers: { id: Record<string, string>; path: string; config: boolean }[] = [];
  for (const [i, c] of configs.entries()) {
    const path = 'manifestConfigs[' + i + ']';
    const id = c?.resourceIdentifier;
    if (!isObject(id)) return path + '.resourceIdentifier';
    const name = [id.group, id.resource, id.namespace, id.name].join('/');
    const strategy = c.updateStrategy;
    if (
      strategy !== undefined &&
      (!isObject(strategy) ||
        (c.updateStrategy.type !== undefined &&
          !['Update', 'CreateOnly', 'ServerSideApply', 'ReadOnly'].includes(
            c.updateStrategy.type
          )) ||
        (c.updateStrategy.serverSideApply?.fieldManager !== undefined &&
          typeof c.updateStrategy.serverSideApply.fieldManager !== 'string'))
    )
      return (
        path +
        '.updateStrategy.type · ' +
        name +
        ' · Update / CreateOnly / ServerSideApply / ReadOnly'
      );
    const prior = configRows.get(name);
    if (prior !== undefined)
      return (
        'manifestConfigs[' +
        prior +
        '] / ' +
        path +
        ' · ' +
        name +
        ' · ' +
        (configs[prior].updateStrategy?.type || 'Update') +
        ' / ' +
        (strategy?.type || 'Update')
      );
    configRows.set(name, i);
    identifiers.push({
      id: c.resourceIdentifier,
      path: path + '.resourceIdentifier',
      config: true,
    });
  }
  if (policy === 'SelectivelyOrphan')
    rules.forEach((id: Record<string, string>, i: number) =>
      identifiers.push({
        id,
        path: 'deleteOption.selectivelyOrphans.orphaningRules[' + i + ']',
        config: false,
      })
    );
  for (const { id, path, config } of identifiers) {
    if (
      !id ||
      ![id.name, id.resource].every(v => typeof v === 'string' && v.trim()) ||
      ![id.namespace, id.group].every(v => v === undefined || typeof v === 'string')
    )
      return path + ' · group / resource / namespace / name';
    if (
      !manifests.some(m => {
        const { matches, plural, target } = manifestAddress(undefined, m);
        return config
          ? configTargets(id, target)
          : matches(id) && (!plural || plural === id.resource);
      })
    )
      return (
        path +
        ' · ' +
        [id.group, id.resource, id.namespace, id.name].filter(Boolean).join('/') +
        ' · ' +
        t('No matching manifest. Check the target or remove the rule.')
      );
  }
}
export function validWorkDraft(spec: unknown) {
  return isObject(spec) && !workDraftProblem(spec, k => k);
}
export function placementRefsProblem(refs: unknown, t: (key: string) => string) {
  if (!Array.isArray(refs) || !refs.length)
    return 'placementRefs · ' + t('Include this Placement and at least one named manifest.');
  const seen = new Set<string>();
  for (const [i, ref] of refs.entries()) {
    const path = 'placementRefs[' + i + ']';
    if (typeof ref?.name !== 'string' || !ref.name.trim() || ref.name.trim() !== ref.name)
      return path + '.name';
    if (seen.has(ref.name)) return path + '.name · ' + t('Duplicate placement') + ' · ' + ref.name;
    seen.add(ref.name);
    const strategy = ref.rolloutStrategy;
    if (strategy === undefined) continue;
    if (!['All', 'Progressive', 'ProgressivePerGroup'].includes(strategy?.type ?? 'All'))
      return path + '.rolloutStrategy.type';
    for (const key of ['all', 'progressive', 'progressivePerGroup']) {
      const config = strategy?.[key];
      if (config === undefined) continue;
      const groups = config?.mandatoryDecisionGroups ?? [];
      if (
        !isObject(config) ||
        !Array.isArray(groups) ||
        groups.some(
          g =>
            !g ||
            (g.groupName !== undefined && typeof g.groupName !== 'string') ||
            (g.groupIndex !== undefined && !Number.isInteger(g.groupIndex))
        )
      )
        return path + '.rolloutStrategy.' + key + '.mandatoryDecisionGroups';
      for (const field of ['maxFailures', 'maxConcurrency', 'minSuccessTime', 'progressDeadline'])
        if (config[field] !== undefined && !['string', 'number'].includes(typeof config[field]))
          return path + '.rolloutStrategy.' + key + '.' + field;
    }
  }
}
export function validPlacementRefs(refs: unknown) {
  return !placementRefsProblem(refs, k => k);
}

function readManifests(text: string) {
  const objects = parseYaml(text).filter(doc => doc !== null);
  const [first] = objects;
  const spec =
    objects.length === 1 &&
    isObject(first) &&
    'workload' in first &&
    !['kind', 'apiVersion', 'metadata', 'spec', 'status'].some(key => key in first)
      ? first
      : { workload: { manifests: objects } };

  return spec;
}

type SpecEditorProps =
  | { item: KubeObject; createWork?: false }
  | { item: ManagedCluster; createWork: true };

/** Keep the original target and version while watches continue to update the detail page. */
export function SpecEditor({
  item,
  createWork,
  disabled,
  currentTargets,
  preview,
  guard,
}: SpecEditorProps & {
  disabled?: boolean;
  currentTargets?: string[];
  preview?: (spec: Record<string, any>, reportRemoval: (names: string | null) => void) => ReactNode;
  guard?: () => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const { label } = useOCMPageConnections();
  const [target, setTarget] = useState<KubeObject>();
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [spec, setSpec] = useState<Record<string, any>>();
  const { busy, error, setError, run } = useWriteAction();
  const [done, setDone] = useState<Receipt>();
  // null means the impact is unknown. An empty string means the check ruled out removing all.
  const [removed, setRemoved] = useState<string | null>(null);
  const [accepted, accept] = useState<string | null>();
  const acknowledge = (value: boolean) => accept(value ? removed : undefined);
  const acknowledged = accepted === removed;
  const [invalid, setInvalid] = useState(false);
  const title = createWork ? t('Create ManifestWork') : t('Edit Spec');
  const stale = t('The target changed. Close and reopen this dialog.');
  const targetName = createWork ? name : target?.metadata.name;
  const namespace = createWork ? target?.metadata.name : target?.metadata.namespace;
  const changed =
    !!target &&
    (!!item.metadata.deletionTimestamp ||
      target.cluster !== item.cluster ||
      target.metadata.uid !== item.metadata.uid ||
      (!createWork &&
        target.metadata.resourceVersion !== item.metadata.resourceVersion &&
        JSON.stringify(target.jsonData.spec) !== JSON.stringify(item.jsonData.spec)));
  // Serialize only for the review step, and only once per review.
  const currentYaml = useMemo(
    () => (target && spec && !createWork ? toYaml(target.jsonData.spec ?? {}) : ''),
    [target, spec, createWork]
  );
  const proposedYaml = useMemo(() => (spec ? toYaml(spec) : ''), [spec]);
  const open = () => {
    acknowledge(false);
    setTarget(item);
    setText(createWork ? '' : toYaml(item.jsonData.spec ?? {}));
    setName('');
    setSpec(undefined);
    setDone(undefined);
    setInvalid(false);
    setError('');
  };
  const close = () => {
    if (busy) return;
    setTarget(undefined);
    setSpec(undefined);
    setText('');
  };
  function review() {
    setError('');
    const invalidWork = t(
      'Enter valid YAML manifests or one ManifestWork spec with workload.manifests. Check unique resource names, configuration targets, strategies and retention rules. Omit generateName.'
    );
    try {
      const next = createWork ? readManifests(text) : readSpec(text);
      const issue = createWork ? undefined : kindProblem(item.kind, next);
      if (issue) {
        setError(t(issue));
        return;
      }
      if (!createWork && item.kind === 'Placement' && !delegatedScheduling(item.metadata)) {
        const problem = placementProblem(next);
        if (problem) {
          setError(t(problem));
          return;
        }
      }
      if (!createWork && item.kind === 'ClusterManagementAddOn' && !validInstallStrategy(next)) {
        setError(t('Invalid install strategy'));
        return;
      }
      const problem =
        createWork || item.kind === 'ManifestWork'
          ? workDraftProblem(next, t)
          : item.kind === 'ManifestWorkReplicaSet'
          ? placementRefsProblem(next.placementRefs, t) ||
            workDraftProblem(next.manifestWorkTemplate, t)
          : undefined;
      if (problem) {
        setError(
          (createWork
            ? invalidWork
            : t('Check the manifest names, update strategies and deletion policy.')) +
            ' ' +
            problem
        );
        return;
      }
      if (!createWork && JSON.stringify(next) === JSON.stringify(target.jsonData.spec)) {
        setError(t('No changes to review.'));
        return;
      }
      acknowledge(false);
      setRemoved(null);
      setSpec(next);
    } catch (e) {
      setError(
        yamlProblem(
          e,
          t,
          createWork ? invalidWork : t('Enter one YAML mapping containing only the fields of spec.')
        )
      );
    }
  }
  const nested =
    createWork &&
    list(spec?.workload?.manifests).filter(
      m => m.kind === 'ManifestWork' && apiGroup(m.apiVersion) === workGroup
    );
  const automatic =
    item.kind === 'ClusterManagementAddOn' && spec?.installStrategy?.type === 'Placements';
  const emptyInstall = automatic && !spec.installStrategy.placements?.length;
  const requiresAcknowledgement = !!nested?.length || emptyInstall || (automatic && removed !== '');
  const confirmRisk = requiresAcknowledgement && !acknowledged;
  const buildRequest = () =>
    createWork
      ? createRequest(ManifestWork, target.cluster, namespace, name, spec)
      : patchRequest(item, '/spec', spec);
  function submit() {
    if (!target || !spec || changed || busy || disabled || invalid || confirmRisk) return;
    run(async () => {
      if (guard && !(await guard())) throw new Error(stale);
      if (createWork && !(await isLiveObject(target))) throw new Error(stale);
      const write = buildRequest();
      setDone(receipt(write, await sendHubRequest(write, 'save')));
    });
  }
  return (
    <>
      <Button
        variant="outlined"
        size="small"
        disabled={disabled || !!item.metadata.deletionTimestamp}
        onClick={open}
      >
        {title}
      </Button>
      <Dialog open={!!target} onClose={close} fullWidth maxWidth="md">
        <DialogTitle>{title}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2}>
            <Typography>
              {t('Hub')} · {target && label(target.cluster)} /{' '}
              {createWork ? ManifestWork.kind : target?.kind} /{' '}
              {[namespace, targetName].filter(Boolean).join('/')}
            </Typography>
            {done ? (
              <Saved change={done} />
            ) : (
              <>
                {disabled && (
                  <Alert severity="warning">
                    {t('Waiting for the hub connection to recover.')}
                  </Alert>
                )}
                {changed && (
                  <Alert severity="warning">
                    {stale}
                    {!createWork &&
                      target?.cluster === item.cluster &&
                      target.metadata.uid === item.metadata.uid &&
                      !item.metadata.deletionTimestamp && (
                        <>
                          <h4>{t('Changes since editing began')}</h4>
                          <YamlDiff
                            before={toYaml(target.jsonData.spec ?? {})}
                            after={toYaml(item.jsonData.spec ?? {})}
                          />
                          <h4>{t('Your draft')}</h4>
                          <pre>{text}</pre>
                          <Button
                            disabled={busy}
                            onClick={() => {
                              setTarget(item);
                              setSpec(undefined);
                              setInvalid(false);
                              setError('');
                            }}
                          >
                            {t('Keep draft and review against latest spec')}
                          </Button>
                        </>
                      )}
                  </Alert>
                )}
                {error && <Alert severity="error">{error}</Alert>}
                {spec ? (
                  <>
                    <Alert severity="warning">
                      {t(
                        'Review the target and proposed spec. This may change resources on managed clusters.'
                      )}
                    </Alert>
                    {target && (
                      <ChangePreview
                        kind={createWork ? 'ManifestWork' : target.kind}
                        cluster={target.cluster}
                        namespace={namespace}
                        name={targetName}
                        currentTargets={currentTargets}
                        status={target.jsonData.status}
                        before={createWork ? undefined : target.jsonData.spec}
                        after={spec}
                      />
                    )}
                    {item.kind === 'ClusterPermission' && (
                      <PermissionReview
                        hub={item.cluster}
                        member={namespace}
                        name={targetName}
                        spec={spec}
                      />
                    )}
                    {preview?.(spec, setRemoved)}
                    {requiresAcknowledgement && (
                      <Alert severity="warning">
                        {removed
                          ? t('All visible installations are marked for removal') + ' · ' + removed
                          : emptyInstall
                          ? t('No placements. All installations may be removed.')
                          : automatic
                          ? t('Cleanup targets could not be verified')
                          : t('This will deliver a nested ManifestWork to the selected cluster.')}
                        {nested &&
                          nested.map(m => (
                            <div key={m.metadata.namespace + '/' + m.metadata.name}>
                              {m.metadata.namespace}/{m.metadata.name}
                            </div>
                          ))}
                        {nested?.length === 1 &&
                          spec.workload.manifests.length === 1 &&
                          nested[0].spec && (
                            <Button
                              disabled={busy}
                              onClick={() => {
                                setText(toYaml(nested[0].spec));
                                setSpec(undefined);
                                setInvalid(false);
                              }}
                            >
                              {t('Use the inner spec on the selected cluster')}
                            </Button>
                          )}
                        <label>
                          <input
                            type="checkbox"
                            checked={acknowledged}
                            onChange={e => acknowledge(e.target.checked)}
                          />
                          {t('I intend this change')}
                        </label>
                      </Alert>
                    )}
                    <DryRun
                      build={buildRequest}
                      disabled={busy || changed || disabled}
                      run={run}
                      setInvalid={setInvalid}
                    />
                    {!createWork && (
                      <>
                        <YamlDiff before={currentYaml} after={proposedYaml} />
                        <Expandable title={t('Current Spec')}>
                          <pre>{currentYaml}</pre>
                        </Expandable>
                      </>
                    )}
                    <Typography variant="subtitle2">{t('Proposed Spec')}</Typography>
                    <pre style={{ overflow: 'auto' }}>{proposedYaml}</pre>
                  </>
                ) : (
                  <>
                    {createWork && (
                      <TextField
                        label={t('ManifestWork Name')}
                        value={name}
                        onChange={e => setName(e.target.value.trim())}
                        required
                      />
                    )}
                    {createWork && (
                      <Expandable title={t('ManifestWork spec example')}>
                        <pre>
                          {toYaml({
                            workload: {
                              manifests: [
                                {
                                  apiVersion: 'v1',
                                  kind: 'ConfigMap',
                                  metadata: { name: 'settings', namespace: 'apps' },
                                },
                              ],
                            },
                            executor: {
                              subject: {
                                type: 'ServiceAccount',
                                serviceAccount: { namespace: 'ops', name: 'reader' },
                              },
                            },
                            deleteOption: { propagationPolicy: 'Orphan' },
                            manifestConfigs: [
                              {
                                resourceIdentifier: {
                                  resource: 'configmaps',
                                  namespace: 'apps',
                                  name: 'settings',
                                },
                                updateStrategy: { type: 'ReadOnly' },
                              },
                            ],
                          })}
                        </pre>
                      </Expandable>
                    )}
                    <TextField
                      multiline
                      minRows={10}
                      maxRows={24}
                      label={createWork ? t('Manifests (YAML)') : 'spec (YAML)'}
                      helperText={
                        createWork
                          ? t(
                              'Separate manifests with --- or enter one ManifestWork spec starting at workload. You can include executor, deleteOption and manifestConfigs.'
                            )
                          : t('Edit the fields inside spec. Metadata and status are preserved.')
                      }
                      value={text}
                      onChange={e => setText(e.target.value)}
                      inputProps={{ spellCheck: false, style: { fontFamily: 'monospace' } }}
                    />
                  </>
                )}
              </>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button disabled={busy} onClick={close}>
            {done ? t('Close') : t('Cancel')}
          </Button>
          {!done &&
            (spec ? (
              <>
                <Button
                  disabled={busy}
                  onClick={() => {
                    setSpec(undefined);
                    setInvalid(false);
                    setError('');
                  }}
                >
                  {t('Back')}
                </Button>
                <Button
                  variant="contained"
                  disabled={confirmRisk || invalid || busy || changed || disabled}
                  onClick={submit}
                >
                  {createWork ? t('Confirm Creation') : t('Confirm Update')}
                </Button>
              </>
            ) : (
              <Button
                variant="contained"
                onClick={review}
                disabled={changed || !text.trim() || (createWork && !name)}
              >
                {t('Review Changes')}
              </Button>
            ))}
        </DialogActions>
      </Dialog>
    </>
  );
}

/** Rules of a kind that apply both when it is created and when its spec is edited. */
export function kindProblem(kind: string, spec: Record<string, any>) {
  if (kind === 'PolicyAutomation') return automationProblem(spec);
  if (kind === 'ClusterPermission') return permissionDraftProblem(spec);
}

export function automationProblem(spec: Record<string, any>) {
  const { mode, automationDef, policyRef } = spec;
  if (
    ![policyRef, automationDef?.name, automationDef?.secret].every(
      v => typeof v === 'string' && v.trim()
    )
  )
    return 'Specify policyRef, automationDef.name and automationDef.secret.';
  if (!['disabled', 'once', 'everyEvent'].includes(mode))
    return 'Choose disabled, once or everyEvent for mode.';
  if (
    spec.delayAfterRunSeconds !== undefined &&
    (!Number.isSafeInteger(spec.delayAfterRunSeconds) || spec.delayAfterRunSeconds < 0)
  )
    return 'delayAfterRunSeconds must be a nonnegative integer.';
}
