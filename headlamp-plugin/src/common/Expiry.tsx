import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import type { ManagedServiceAccount } from '../resources';
import { elapsedTime } from './duration';

export function tokenFailure(account: ManagedServiceAccount) {
  if (account.metadata.deletionTimestamp) return;
  const failure = account.jsonData.status?.conditions?.find(
    c => c.type === 'TokenReported' && c.status === 'False'
  );
  if (failure)
    return [failure.reason || 'TokenReported=False', failure.message].filter(Boolean).join(' · ');
}

// The issuer can shorten a requested validity. The agent checks 5 seconds after
// 80% of the actual lifetime, even when the deprecated rotation.enabled is false.
export function tokenTiming(account: ManagedServiceAccount, now: number) {
  const status = account.jsonData.status;
  const time = status?.expirationTimestamp;
  const expires = Date.parse(time);
  const start = Date.parse(status?.tokenSecretRef?.lastRefreshTimestamp);
  const lifetime = expires - start;
  const refreshAt = lifetime > 0 ? start + lifetime * 0.8 : undefined;
  const state =
    expires <= now
      ? 'Expired'
      : refreshAt === undefined
      ? expiryState(time, now)
      : now >= refreshAt + 5000
      ? 'Token refresh overdue'
      : undefined;
  return {
    time,
    lifetime,
    refresh: refreshAt !== undefined ? new Date(refreshAt).toISOString() : undefined,
    state,
  };
}

export function TokenRotation({ account, now }: { account: ManagedServiceAccount; now: number }) {
  const { t } = useTranslation();
  const { lifetime, refresh } = tokenTiming(account, now);
  return (
    <>
      <div>{t('Automatic rotation')}</div>
      <div>
        {t('Requested validity')} · {account.jsonData.spec?.rotation?.validity || t('Default')}
      </div>
      <div>
        {t('Actual validity')} · {lifetime > 0 ? elapsedTime(lifetime) : '-'}
      </div>
      <div>
        {t('Expected refresh')} · {refresh || '-'}
      </div>
    </>
  );
}

export function TokenExpiry({ account, now }: { account: ManagedServiceAccount; now: number }) {
  const { t } = useTranslation();
  const { time, state } = tokenTiming(account, now);
  const remaining = Date.parse(time) - now;
  return (
    <>
      {state && <strong>{t(state)} · </strong>}
      {time || '-'}
      {remaining > 0 && <> · {t('{{duration}} remaining', { duration: elapsedTime(remaining) })}</>}
    </>
  );
}

export function accountDeadline(account: {
  metadata: { creationTimestamp?: string };
  spec?: { ttlSecondsAfterCreation?: number };
}) {
  const ttl = account.spec?.ttlSecondsAfterCreation;
  if (typeof ttl !== 'number' || ttl < 0) return;
  const date = new Date(Date.parse(account.metadata.creationTimestamp ?? '') + ttl * 1000);
  if (Number.isFinite(date.getTime())) return date.toISOString();
}

export function expiryState(time: string | undefined, now: number) {
  const remaining = Date.parse(time ?? '') - now;
  if (remaining <= 0) return 'Expired';
  if (remaining <= 7 * 86400000) return 'Expires within 7 days';
}

/** An expiry timestamp, flagged once `now` has passed it. */
export function Expiry({ time, now }: { time?: string; now: number }) {
  const { t } = useTranslation();
  const state = expiryState(time, now);
  return (
    <>
      {state === 'Expired'
        ? t('Expired · {{time}}', { time })
        : state
        ? t('Expires within 7 days · {{time}}', { time })
        : time || '-'}
    </>
  );
}
