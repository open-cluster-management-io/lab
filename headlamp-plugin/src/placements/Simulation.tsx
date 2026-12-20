import { ApiProxy, useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { SimpleTable } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert, Button, TextField } from '@mui/material';
import { dequal as equal } from 'dequal/lite';
import { ReactNode, useState } from 'react';
import { gateEnabled, useHubManager } from '../common/useHubManager';
import { delegatedScheduling } from '../map/resources';
import { Placement } from '../resources';
import { placementProblem } from './selection';

interface Inputs {
  placement: Pick<Placement, 'cluster' | 'metadata' | 'jsonData'>;
  proposed?: Record<string, any>;
  eligible: string[];
  selected?: Set<string>;
  snapshot?: unknown;
  renderImpact?: (prediction?: ReturnType<typeof simulationRows>) => ReactNode;
}
interface DebugResult {
  placement?: {
    metadata: { name: string; namespace: string };
    spec?: { numberOfClusters?: number };
  };
  filteredPipelineResults?: { name: string; filteredClusters: string[] }[];
  prioritizeResults?: { name: string; weight: number; scores: Record<string, number> }[];
  aggregatedScores?: { clusterName: string; score: number }[];
  error?: string;
}

// The debug endpoint decodes JSON directly, without Kubernetes CRD defaulting.
// An omitted weight would otherwise disable this prioritizer in the simulation.
function debuggerSpec(draft: Record<string, any>) {
  const policy = draft?.prioritizerPolicy;
  if (!Array.isArray(policy?.configurations)) return draft;
  const configurations = policy.configurations.map(c => {
    if (!c?.scoreCoordinate) return c;
    const coordinate = c.scoreCoordinate;
    return {
      ...c,
      weight: c.weight ?? 1,
      scoreCoordinate: { ...coordinate, type: coordinate.type ?? 'BuiltIn' },
    };
  });
  return { ...draft, prioritizerPolicy: { ...policy, configurations } };
}

// The debugger re-encodes Go structs, adding empty selectors and omitting zero weights.
// Keep explicit target counts and toleration seconds, including zero.
function comparableSpec(value: unknown, parent = ''): unknown {
  if (Array.isArray(value)) return value.map(item => comparableSpec(item));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .map(([key, field]) => [key, comparableSpec(field, key)] as const)
      .filter(([key, field]) => {
        // Empty label values are significant. Optional string fields on structs use omitempty.
        if (field === '' && parent !== 'matchLabels') return false;
        if (field === 0 && (key === 'clustersPerDecisionGroup' || key === 'weight')) return false;
        return field !== null && (typeof field !== 'object' || Object.keys(field).length > 0);
      })
  );
}

function simulationRows(result: DebugResult, { placement, proposed, eligible, selected }: Inputs) {
  const evaluated = result?.placement;
  const pipeline = result?.filteredPipelineResults;
  const scores = result?.aggregatedScores ?? [];
  const limit = (proposed ?? placement.jsonData.spec)?.numberOfClusters ?? undefined;
  const prioritizers = result?.prioritizeResults ?? [];
  if (
    result?.error ||
    !evaluated?.spec ||
    (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) ||
    !Array.isArray(prioritizers) ||
    !prioritizers.every(
      p =>
        p &&
        typeof p.name === 'string' &&
        Number.isSafeInteger(p.weight) &&
        Object.values(p.scores ?? {}).every(Number.isSafeInteger)
    ) ||
    !Array.isArray(scores) ||
    !Array.isArray(pipeline) ||
    pipeline.length < 2 ||
    !pipeline.every(
      stage =>
        stage &&
        typeof stage.name === 'string' &&
        Array.isArray(stage.filteredClusters) &&
        stage.filteredClusters.every(cluster => typeof cluster === 'string' && !!cluster)
    )
  )
    return;
  // Each cumulative filter returns the survivors. The input to the first stage is local.
  let previous = eligible;
  const stages = [];
  for (const stage of pipeline) {
    const passed = new Set(stage.filteredClusters);
    const excluded = previous.filter(c => !passed.has(c));
    if (
      passed.size !== stage.filteredClusters.length ||
      (stages.length && passed.size !== previous.length - excluded.length)
    )
      return;
    previous = stage.filteredClusters;
    stages.push({ name: stage.name.split(',').pop(), passed: [...passed], excluded });
  }
  // The debugger can return partial filter output if scheduling failed.
  const final = new Set(previous);
  if (
    final.size !== scores.length ||
    !scores.every(s => s && Number.isSafeInteger(s.score) && final.delete(s.clusterName))
  )
    return;
  const scoreOf = (values: Record<string, number>, name: string) =>
    Object.prototype.hasOwnProperty.call(values ?? {}, name) ? values[name] : 0;
  for (const row of scores) {
    const total = prioritizers.reduce(
      (sum, p) => sum + scoreOf(p.scores, row.clusterName) * p.weight,
      0
    );
    if (total !== row.score) return;
  }
  const ranked = [...scores]
    .sort(
      (a, b) =>
        b.score - a.score ||
        (a.clusterName < b.clusterName ? -1 : a.clusterName > b.clusterName ? 1 : 0)
    )
    .map(({ clusterName, score }, index) => ({
      clusterName,
      score,
      rank: index + 1,
      details: prioritizers.map(p => {
        const value = scoreOf(p.scores, clusterName);
        return p.name + ' · ' + value + ' × ' + p.weight + ' = ' + value * p.weight;
      }),
    }));
  const targets = ranked.slice(0, limit ?? ranked.length).map(row => row.clusterName);
  const targetSet = new Set(targets);
  return {
    stages,
    ranked,
    targets,
    added: selected && targets.filter(c => !selected.has(c)),
    removed: selected && [...selected].filter(c => !targetSet.has(c)),
  };
}

export function Simulation(props: Inputs) {
  const { cluster, metadata } = props.placement;
  const manager = useHubManager(cluster);
  if (
    !manager ||
    !gateEnabled(manager, 'placementConfiguration', 'PlacementDebugServer') ||
    !cluster ||
    metadata.deletionTimestamp ||
    delegatedScheduling(metadata)
  )
    return <>{props.renderImpact?.()}</>;
  const service = manager.metadata.name + '-placement';
  const key = JSON.stringify([
    cluster,
    service,
    manager.metadata.uid,
    metadata.namespace,
    metadata.name,
    metadata.uid,
    metadata.resourceVersion,
    props.proposed,
    props.snapshot,
    props.eligible,
    props.selected && [...props.selected],
  ]);
  return <RunSimulation key={key} service={service} {...props} />;
}

function RunSimulation(inputs: Inputs & { service: string }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [rows, setRows] = useState<ReturnType<typeof simulationRows>>();
  const { placement, proposed, service } = inputs;
  const { name, namespace } = placement.metadata;
  const [imported, setImported] = useState(false);
  const [text, setText] = useState('');
  const debugPath =
    '/debug/placements/' +
    (proposed ? '' : encodeURIComponent(namespace) + '/' + encodeURIComponent(name));
  const expectedSpec = proposed ? debuggerSpec(proposed) : placement.jsonData.spec;
  const body =
    proposed &&
    JSON.stringify({
      apiVersion: Placement.apiVersion,
      kind: Placement.kind,
      metadata: { name, namespace },
      spec: expectedSpec,
    });
  function show(response: DebugResult, fromImport: boolean) {
    const evaluated = response?.placement;
    if (
      evaluated &&
      (evaluated.metadata?.name !== name ||
        evaluated.metadata?.namespace !== namespace ||
        !equal(comparableSpec(evaluated.spec), comparableSpec(expectedSpec)))
    ) {
      setError(t('The response does not match this Placement and spec.'));
      return;
    }
    const result = simulationRows(response, inputs);
    if (!result) {
      setError(
        (typeof response?.error === 'string' && response.error) ||
          t('The scheduler returned incomplete results.')
      );
      return;
    }
    const visible = new Set(inputs.eligible);
    const outside = result.stages[0].passed.filter(name => !visible.has(name));
    if (outside.length) {
      setError(t('Clusters outside the visible eligible set') + ' · ' + outside.join(', '));
      return;
    }
    setError('');
    setImported(fromImport);
    setRows(result);
  }
  function readResult() {
    try {
      show(JSON.parse(text), true);
    } catch {
      setError(t('Invalid debugger response.'));
    }
  }
  async function run() {
    const problem = placementProblem(proposed);
    if (problem) {
      setError(t(problem));
      return;
    }
    const root =
      '/api/v1/namespaces/open-cluster-management-hub/services/https:' +
      encodeURIComponent(service) +
      ':https/proxy';
    setBusy(true);
    setError('');
    setRows(undefined);
    try {
      const response: DebugResult = await ApiProxy.clusterRequest(root + debugPath, {
        cluster: placement.cluster,
        autoLogoutOnAuthError: false,
        method: proposed ? 'POST' : 'GET',
        ...(proposed && {
          headers: { 'Content-Type': 'application/json' },
          body,
        }),
      });
      show(response, false);
    } catch (e) {
      setError(
        t('Could not reach the placement debugger. Check the service and access permissions.') +
          (e instanceof Error ? ' ' + e.message : '')
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <Button variant="outlined" size="small" disabled={busy} onClick={run}>
        {busy
          ? t('Loading…')
          : proposed
          ? t('Simulate proposed Placement')
          : t('Simulate current Placement')}
      </Button>
      {error && (
        <>
          <Alert severity="warning">{error}</Alert>
          <details>
            <summary>{t('Import a debugger response')}</summary>
            <p>
              {t(
                'Use a response from this hub for the same Placement and spec. The JSON is checked locally.'
              )}
            </p>
            <pre style={{ overflow: 'auto' }}>
              {proposed ? 'POST' : 'GET'} {debugPath}
              {body && '\n' + body}
            </pre>
            <TextField
              fullWidth
              multiline
              minRows={2}
              maxRows={6}
              label={t('Debugger response (JSON)')}
              value={text}
              onChange={event => setText(event.target.value)}
            />
            <Button size="small" disabled={!text.trim()} onClick={readResult}>
              {t('Show results')}
            </Button>
          </details>
        </>
      )}
      {rows && (
        <>
          {imported && (
            <Alert severity="info">
              {t('Imported result. The source hub cannot be verified from the response.')}
            </Alert>
          )}
          <p>
            {t(
              'Scheduler simulation. No changes were saved. The first filter compares against visible eligible clusters.'
            )}
          </p>
          <SimpleTable
            data={rows.stages}
            columns={[
              { label: t('Filter'), datum: 'name' },
              { label: t('Passed'), getter: r => r.passed.join(', ') || '-' },
              { label: t('Excluded at this step'), getter: r => r.excluded.join(', ') || '-' },
            ]}
          />
          <p>
            {t('Predicted targets')} · {rows.targets.join(', ') || t('None')}
          </p>
          {rows.added && (
            <div>
              {t('Added')} · {rows.added.join(', ') || '-'}
            </div>
          )}
          {rows.removed && (
            <div>
              {t('Removed')} · {rows.removed.join(', ') || '-'}
            </div>
          )}
          {!!rows.ranked.length && (
            <SimpleTable
              data={rows.ranked}
              columns={[
                { label: t('Rank'), datum: 'rank' },
                { label: t('Cluster'), datum: 'clusterName' },
                { label: t('Score × weight'), getter: r => r.details.join(' / ') || '-' },
                { label: t('Total score'), datum: 'score' },
              ]}
            />
          )}
        </>
      )}
      {inputs.renderImpact?.(rows)}
    </div>
  );
}
