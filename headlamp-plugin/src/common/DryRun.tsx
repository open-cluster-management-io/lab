import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Alert, Button } from '@mui/material';
import { dequal as equal } from 'dequal/lite';
import { useState } from 'react';
import { stringify } from 'yaml';
import { YamlDiff } from './ChangePreview';
import { bindingFields, HubRequest, sendHubRequest } from './writes';

type Data = Record<string, any>;

// Compare the expected object with admission's response. Do not include generated metadata,
// status or CSR contents. The patch builder only emits add/remove operations on object fields.
function reviewFields(data: Data, metadataOnly: boolean) {
  const { labels, annotations, finalizers, ownerReferences } = data.metadata ?? {};
  const metadata = { labels, annotations, finalizers, ownerReferences };
  return JSON.parse(
    JSON.stringify(
      metadataOnly ? { metadata } : { metadata, spec: data.spec, ...bindingFields(data) }
    )
  );
}

/** Remove the entries that admission left unchanged from both sides. */
function dropUnchanged(before: Data, after: Data) {
  for (const key of Object.keys(before)) {
    if (equal(before[key], after[key])) {
      delete before[key];
      delete after[key];
    }
  }
}

export function admissionDiff(request: HubRequest, response: Data) {
  if (request.method === 'DELETE') return;
  const patch = request.method === 'PATCH';
  const metadataOnly = request.method === 'PUT';
  const submitted = reviewFields(
    patch ? request.original ?? {} : (request.body as Data),
    metadataOnly
  );
  if (patch) {
    for (const op of JSON.parse(JSON.stringify(request.body)) as Data[]) {
      if (op.op === 'test') continue;
      const parts = op.path
        .slice(1)
        .split('/')
        .map((k: string) => k.replace(/~1/g, '/').replace(/~0/g, '~'));
      const key = parts.pop();
      let parent = submitted;
      for (const part of parts) parent = parent[part] ??= {};
      if (op.op === 'remove') delete parent[key];
      else parent[key] = op.value;
    }
  }
  const returned = reviewFields(response, metadataOnly);
  // A single mutated label must not expose unrelated annotations such as last-applied YAML.
  for (const key of ['labels', 'annotations']) {
    const expected = submitted.metadata[key];
    const actual = returned.metadata[key];
    if (expected && actual) dropUnchanged(expected, actual);
  }
  dropUnchanged(submitted.metadata, returned.metadata);
  // Keep unrelated data out of the diff, especially when a webhook only adds a label.
  dropUnchanged(submitted, returned);
  if (equal(submitted, returned)) return;
  return { before: stringify(submitted), after: stringify(returned) };
}

export function DryRun({
  build,
  disabled,
  run,
  setInvalid,
  label,
}: {
  label?: string;
  build: () => HubRequest;
  disabled: boolean;
  run: (action: () => Promise<void>) => Promise<void>;
  setInvalid: (invalid: boolean) => void;
}) {
  const { t } = useTranslation();
  const [result, setResult] = useState<{ diff?: ReturnType<typeof admissionDiff> }>();
  function check() {
    setInvalid(true);
    setResult(undefined);
    run(async () => {
      const write = build();
      const response = await sendHubRequest(write, 'dryRun').catch(e => {
        if (/execute-as/i.test(e?.message))
          throw new Error(t('Hub denied execute-as') + ' · ' + write.hub + ' · ' + e.message);
        throw e;
      });
      if (!response || response.status === 'Failure')
        throw new Error(response?.message || t('The request failed.'));
      setResult({ diff: admissionDiff(write, response) });
      setInvalid(false);
    });
  }
  return (
    <div>
      <Button disabled={disabled} onClick={check}>
        {label || t('Server-side dry run')}
      </Button>
      {result && (
        <Alert severity={result.diff ? 'warning' : 'success'}>
          {result.diff
            ? t('The server adjusted the proposed fields. Review the diff before saving.')
            : t('Server validation passed. Nothing was saved.')}
          {result.diff && <YamlDiff {...result.diff} />}
        </Alert>
      )}
    </div>
  );
}
