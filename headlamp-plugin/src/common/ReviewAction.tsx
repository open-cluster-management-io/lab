import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
} from '@mui/material';
import { ReactNode, useState } from 'react';
import { useOCMPageConnections } from '../helpers';
import { DryRun } from './DryRun';
import { Receipt, receipt, Saved } from './Progress';
import { useWriteAction } from './useWriteAction';
import { HubRequest, sendHubRequest } from './writes';

export interface ReviewedAction {
  hub: string;
  target: string;
  details: ReactNode;
  /** Resolves false when the reviewed objects no longer match the hub; submit is then skipped. */
  guard?: () => Promise<boolean>;
  buildRequest: () => HubRequest;
}

/** Capture the exact object and request at review time, including across watch updates. */
export function ReviewAction({
  title,
  onStart,
  children,
  review,
  disabled = false,
  sourceChanged = false,
  unavailable = false,
  destructive = false,
}: {
  title: string;
  onStart?: () => void;
  children?: ReactNode;
  review: () => ReviewedAction;
  disabled?: boolean;
  sourceChanged?: boolean;
  unavailable?: boolean;
  destructive?: boolean;
}) {
  const { t } = useTranslation();
  const { label, clusters } = useOCMPageConnections();
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState<ReviewedAction>();
  const { run, error, setError, busy } = useWriteAction();
  const [done, setDone] = useState<Receipt>();
  const [invalid, setInvalid] = useState(false);
  const stale = t('The target changed. Close and reopen this dialog.');
  const changed = disabled || !!(request && clusters && !clusters.includes(request.hub));
  const blocked = changed || unavailable || sourceChanged;
  function prepare() {
    setError('');
    try {
      setRequest(review());
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function start() {
    onStart?.();
    setRequest(undefined);
    setError('');
    setDone(undefined);
    setInvalid(false);
    setOpen(true);
    if (!children) prepare();
  }
  function close() {
    if (!busy) {
      setOpen(false);
      setRequest(undefined);
    }
  }
  function confirm() {
    if (!request || busy || blocked || done || invalid) return;
    run(async () => {
      if (request.guard && !(await request.guard())) throw new Error(stale);
      const write = request.buildRequest();
      setDone(receipt(write, await sendHubRequest(write, 'save')));
    });
  }
  if (!open && unavailable) return null;
  return (
    <>
      <Button
        size="small"
        variant="outlined"
        disabled={disabled || unavailable}
        color={destructive ? 'error' : 'primary'}
        onClick={start}
      >
        {title}
      </Button>
      <Dialog open={open} onClose={close} maxWidth="md" fullWidth>
        <DialogTitle>{title}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2}>
            {request && (
              <strong>
                {label(request.hub)} / {request.target}
              </strong>
            )}
            {done ? (
              <Saved change={done} />
            ) : (
              <>
                {!busy && unavailable && (
                  <Alert severity="warning">
                    {t('Waiting for the hub connection to recover.')}
                  </Alert>
                )}
                {!busy && !unavailable && changed && <Alert severity="warning">{stale}</Alert>}
                {request && sourceChanged && (
                  <Alert severity="warning">{t('Changes since editing began')}</Alert>
                )}
                {error && <Alert severity="error">{error}</Alert>}
                {request ? request.details : children}
                {request && (
                  <DryRun
                    build={request.buildRequest}
                    disabled={blocked || busy}
                    run={run}
                    setInvalid={setInvalid}
                  />
                )}
              </>
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={close} disabled={busy}>
            {done ? t('Close') : t('Cancel')}
          </Button>
          {!done && request && children && (
            <Button
              disabled={busy}
              onClick={() => {
                setRequest(undefined);
                setInvalid(false);
                setError('');
              }}
            >
              {t('Back')}
            </Button>
          )}
          {!done &&
            (request ? (
              <Button
                disabled={busy || blocked || invalid}
                color={destructive ? 'error' : 'primary'}
                variant="contained"
                onClick={confirm}
              >
                {t('Confirm')}
              </Button>
            ) : (
              children && (
                <Button disabled={blocked} onClick={prepare}>
                  {t('Review Changes')}
                </Button>
              )
            ))}
        </DialogActions>
      </Dialog>
    </>
  );
}
