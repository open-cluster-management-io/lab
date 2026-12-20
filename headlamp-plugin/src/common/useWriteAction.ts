import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { useState } from 'react';

/** Runs one hub request at a time and keeps its busy flag and failure text. */
export function useWriteAction() {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError((e as Error).message || t('The request failed.'));
    } finally {
      setBusy(false);
    }
  }

  return { busy, error, setError, run };
}
