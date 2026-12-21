import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Radio,
  RadioGroup,
  Stack,
  Typography,
} from '@mui/material';
import { useState } from 'react';
import { DryRun } from '../common/DryRun';
import { receipt } from '../common/Progress';
import { useHubManager } from '../common/useHubManager';
import { useWriteAction } from '../common/useWriteAction';
import { isLiveObject, patchRequest, sendHubRequest } from '../common/writes';
import { useOCMPageConnections } from '../helpers';
import type { ManagedCluster } from '../resources';
import { hubSettings } from './HubDetails';
import {
  approvalRequest,
  deniedByHub,
  type PendingRegistration,
  pendingRegistrations,
} from './registration';

export default function JoinCluster({
  cluster,
  disabled,
}: {
  cluster: ManagedCluster;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const { label } = useOCMPageConnections();
  const { busy, error, run } = useWriteAction();
  const [open, setOpen] = useState(false);
  const [requests, setRequests] = useState<PendingRegistration[]>([]);
  // Only the dialog reads the manager. Listed requests keep it while the dialog closes.
  const manager = useHubManager(open || requests.length ? cluster.cluster : '');
  const approvalRules = manager && hubSettings(manager.jsonData.spec);
  const [selected, setSelected] = useState('');
  const [message, setMessage] = useState('');
  const [approvalFailed, setApprovalFailed] = useState(false);
  const [checkedVersion, setCheckedVersion] = useState<string>();
  const version = cluster.metadata.resourceVersion;
  const acceptanceFailed = checkedVersion !== undefined && checkedVersion !== version;
  const request = requests.find(item => item.csr.metadata.uid === selected);
  const accepted = cluster.jsonData.spec?.hubAcceptsClient === true;
  const unavailable = disabled || !!cluster.metadata.deletionTimestamp;

  function act(action: () => Promise<void>) {
    setMessage('');
    run(action);
  }
  function clear() {
    setSelected('');
    setRequests([]);
  }
  function review() {
    setOpen(true);
    setCheckedVersion(undefined);
    setApprovalFailed(false);
    clear();
    act(async () => setRequests(await pendingRegistrations(cluster)));
  }
  const approval = () => approvalRequest(cluster, request.csr);
  const acceptance = () => patchRequest(cluster, '/spec/hubAcceptsClient', true);
  function approve() {
    if (!request || busy || unavailable || approvalFailed) return;
    act(async () => {
      if (!(await isLiveObject(cluster))) {
        throw new Error(t('The target changed. Close and reopen this dialog.'));
      }
      await sendHubRequest(approval(), 'save');
      clear();
      setMessage(t('CSR approval recorded. Certificate issuance may take time.'));
    });
  }
  function accept() {
    if (busy || accepted || unavailable || acceptanceFailed) return;
    act(async () => {
      const write = acceptance();
      receipt(write, await sendHubRequest(write, 'save'));
      setMessage(t('Hub acceptance recorded. Check the Joined condition.'));
    });
  }
  const close = () => {
    if (!busy) setOpen(false);
  };
  return (
    <>
      <Button size="small" variant="outlined" onClick={review} disabled={unavailable}>
        {t('Review Registration')}
      </Button>
      <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
        <DialogTitle>{t('Review Registration')}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2}>
            <Typography>
              {t('Hub')} · {label(cluster.cluster)} / ManagedCluster / {cluster.metadata.name}
            </Typography>
            <Typography>
              {t(
                'Verify the requester and subject before approving a certificate. Hub acceptance is a separate operation.'
              )}
            </Typography>
            {disabled && (
              <Alert severity="warning">{t('Waiting for the hub connection to recover.')}</Alert>
            )}
            {error && <Alert severity="error">{error}</Alert>}
            {message && <Alert severity="success">{message}</Alert>}
            {busy && <Typography>{t('Loading…')}</Typography>}
            {!busy && !error && !message && !requests.length && (
              <Typography>{t('No eligible pending registration CSRs.')}</Typography>
            )}
            {requests.length > 0 && (
              <>
                <RadioGroup
                  value={selected}
                  onChange={e => {
                    setSelected(e.target.value);
                    setApprovalFailed(false);
                  }}
                >
                  {requests.map(({ csr, subject, requester }) => (
                    <FormControlLabel
                      key={csr.metadata.uid}
                      disabled={busy}
                      value={csr.metadata.uid}
                      control={<Radio />}
                      label={
                        <Stack sx={{ overflowWrap: 'anywhere' }}>
                          <strong>{csr.metadata.name}</strong>
                          <span>
                            {t('Requester')} · {requester}
                          </span>
                          <span>
                            {t('Subject')} · {subject}
                          </span>
                          <span>{csr.spec.signerName}</span>
                          {approvalRules && (
                            <span>
                              {t('Automatic approval')} ·{' '}
                              {approvalRules.approval ? t('Enabled') : t('Disabled')} ·{' '}
                              {approvalRules.drivers
                                .map(
                                  d =>
                                    d.type +
                                    ' · ' +
                                    ([...d.identities, ...approvalRules.users].includes(requester)
                                      ? t('Requester listed')
                                      : t('Requester not listed'))
                                )
                                .join(', ')}
                            </span>
                          )}
                          <span>{csr.metadata.creationTimestamp}</span>
                        </Stack>
                      }
                    />
                  ))}
                </RadioGroup>
                {request && (
                  <DryRun
                    key={selected}
                    build={approval}
                    disabled={busy || unavailable}
                    run={run}
                    setInvalid={setApprovalFailed}
                    label={t('Dry run CSR approval')}
                  />
                )}
                <Button
                  variant="outlined"
                  onClick={approve}
                  disabled={!request || busy || unavailable || approvalFailed}
                >
                  {t('Approve Selected CSR')}
                </Button>
              </>
            )}
            <Typography>
              {t('Hub Accepts Client')} ·{' '}
              {accepted
                ? t('Yes')
                : deniedByHub(cluster)
                ? t('Hub access denied')
                : t('Awaiting hub acceptance')}
            </Typography>
            {!accepted && (
              <Alert severity="info">
                {t(
                  'For re-registration, check the agent identity and pending bootstrap request, then accept the existing cluster. A disconnected agent may need fresh bootstrap credentials on the spoke.'
                )}
              </Alert>
            )}
            {!accepted && (
              <Typography>
                {t('Accepting sets spec.hubAcceptsClient to true for this cluster.')}
              </Typography>
            )}
            {!accepted && (
              <DryRun
                key={version}
                build={acceptance}
                disabled={busy || unavailable}
                run={run}
                setInvalid={invalid => setCheckedVersion(invalid ? '' : version)}
                label={t('Dry run hub acceptance')}
              />
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={close} disabled={busy}>
            {t('Close')}
          </Button>
          {!accepted && (
            <Button
              variant="contained"
              disabled={busy || unavailable || acceptanceFailed}
              onClick={accept}
            >
              {t('Accept on Hub')}
            </Button>
          )}
        </DialogActions>
      </Dialog>
    </>
  );
}
