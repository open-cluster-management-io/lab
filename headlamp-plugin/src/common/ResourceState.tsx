import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Loader, SectionBox } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import type { ReactNode } from 'react';

export interface ResourceError {
  status?: number;
  outsideScope?: boolean;
  interrupted?: boolean;
  cluster?: string;
  message: string;
}

export interface ResourceListResult<T> {
  items: T[] | null;
  error: ResourceError | null;
  errors?: ResourceError[] | null;
  isLoading?: boolean;
  isFetching?: boolean;
  hasCompleteSnapshot?: boolean;
  watchErrors?: ResourceError[] | null;
}

// LIST data remains readable when Headlamp reports a failed WATCH separately.
export function watchWarning(
  result: ResourceListResult<unknown>,
  hub?: string
): ResourceError | undefined {
  const warnings = result.watchErrors?.filter(w => !hub || !w.cluster || w.cluster === hub);
  if (!warnings?.length) return;
  const clusters = [...new Set(warnings.map(w => w.cluster).filter(Boolean))];
  return { interrupted: true, message: warnings[0].message, cluster: hub || clusters.join(', ') };
}

type ScopedResult<T> = ResourceListResult<T> & {
  clusterResults?: Record<string, unknown>;
  isSuccess?: boolean;
};

// Headlamp reports placeholder data as a success before the first namespace has loaded.
function outsideNamespaceScope(result: ScopedResult<unknown>, hub: string) {
  return (
    result.isSuccess &&
    (result.hasCompleteSnapshot ?? !result.isFetching) &&
    result.items !== null &&
    result.clusterResults &&
    !result.clusterResults[hub]
  );
}

export function scopedList<T>(result: ScopedResult<T>, hub?: string): ResourceListResult<T> {
  if (hub && result.items?.length === 0 && outsideNamespaceScope(result, hub)) {
    return { items: null, error: { outsideScope: true, message: 'No allowed namespace' } };
  }
  const warning = !result.error && watchWarning(result, hub);
  return warning ? { ...result, error: warning } : result;
}

/** Whether the read was refused or found nothing, so a cached object must not be shown. */
export function accessLost(error?: ResourceError | null) {
  return !!error && [401, 403, 404].includes(error.status);
}

/** Whether cached rows may still be used: nothing interrupted the watch and access remains. */
export function isReadable(result: ResourceListResult<unknown>) {
  return !result.error?.interrupted && !watchWarning(result) && !accessLost(result.error);
}

/** For views that must not show cached rows once a read reports an error. */
export function withoutStaleItems<T>(result: ResourceListResult<T>): ResourceListResult<T> {
  return result.error ? { ...result, items: null } : result;
}

/** Avoid using cached rows for an impact estimate after a connection loses access. */
export function readableItems<T>(result: ResourceListResult<T>): T[] {
  return isReadable(result) ? result.items ?? [] : [];
}

/** Headlamp can return an empty array before every request finishes. */
export function isResourceListLoading({
  items,
  isLoading = false,
  isFetching = false,
  hasCompleteSnapshot,
}: ResourceListResult<unknown>): boolean {
  return (
    isLoading ||
    items === null ||
    (isFetching && (items.length === 0 || hasCompleteSnapshot === false))
  );
}

export type HubListState = 'unavailable' | 'loading' | 'ready';

type HubListResult = ResourceListResult<unknown> & {
  isSuccess?: boolean;
  clusterResults?: Record<
    string,
    { error?: ResourceError | null; isSuccess?: boolean; watchErrors?: ResourceError[] } | undefined
  >;
};

/** The error that one connection contributed to a multi-cluster list, if any. */
export function hubListError(result: HubListResult, cluster: string) {
  const entry = result.clusterResults?.[cluster];
  if (outsideNamespaceScope(result, cluster))
    return { outsideScope: true, cluster, message: 'No allowed namespace' };
  return (
    entry?.error ??
    result.errors?.find(e => e.cluster === cluster) ??
    (result.error?.cluster === cluster || (!entry && !result.error?.cluster)
      ? result.error
      : null) ??
    watchWarning(result, cluster) ??
    (entry?.watchErrors?.length
      ? { interrupted: true, cluster, message: entry.watchErrors[0].message }
      : undefined)
  );
}

/** A failed sign-in invalidates that connection's cached rows, not other hubs' lists. */
export function signedInItems<T extends { cluster: string }>(result: ResourceListResult<T>) {
  if (result.error?.status !== 401 && !result.errors?.some(e => e.status === 401))
    return result.items;
  return result.items?.filter(item => hubListError(result, item.cluster)?.status !== 401) ?? null;
}

/** Classifies one connection's share of a multi-cluster list, so a partial failure is not read as "empty". */
export function hubListState(result: HubListResult, cluster: string): HubListState {
  if (hubListError(result, cluster)) return 'unavailable';
  if (
    result.clusterResults
      ? !result.clusterResults[cluster]?.isSuccess
      : isResourceListLoading(result)
  )
    return 'loading';
  return 'ready';
}

/** Whether an object missing from one connection's share can be treated as absent. */
export function hubListSettled(result: HubListResult, cluster: string) {
  return !result.isFetching && hubListState(result, cluster) === 'ready';
}

export function ResourceErrorNotice({
  error,
  resource,
  hasData = false,
}: {
  error: ResourceError;
  resource: string;
  hasData?: boolean;
}) {
  const { t } = useTranslation();
  if (error.interrupted)
    return (
      <Alert severity="warning">
        {t('Live updates stopped for {{resource}}. Displayed data may be out of date.', {
          resource: [error.cluster, resource].filter(Boolean).join(' / '),
        })}
      </Alert>
    );
  if (error.outsideScope)
    return (
      <Alert severity="info">
        {t('No permitted namespace for {{resource}} on this connection.', { resource })}
      </Alert>
    );
  const status = error.status;
  if (status === 401) {
    return <Alert severity="warning">{t('Sign in to read {{resource}}.', { resource })}</Alert>;
  }
  if (status === 403) {
    return (
      <Alert severity="warning">
        {hasData
          ? t('Access to some {{resource}} was denied. Results may be incomplete.', { resource })
          : t('You do not have permission to read {{resource}}.', { resource })}
      </Alert>
    );
  }
  if (status === 404 && !hasData) {
    return <Alert severity="info">{t('{{resource}} could not be found.', { resource })}</Alert>;
  }
  return (
    <Alert severity={hasData ? 'warning' : 'error'}>
      {hasData
        ? t('Updates for {{resource}} were interrupted.', { resource })
        : t('Could not load {{resource}}.', { resource })}{' '}
      {error.message}
    </Alert>
  );
}

/** Stands in for a detail page whose object is still loading or can no longer be read. */
export function ResourceUnavailable({
  title,
  resource,
  loading,
  error,
}: {
  title: string;
  resource: string;
  loading: string;
  error: ResourceError | null;
}) {
  return (
    <SectionBox title={title}>
      {error ? (
        <ResourceErrorNotice error={error} resource={resource} />
      ) : (
        <Loader title={loading} />
      )}
    </SectionBox>
  );
}

/** One notice for each source that failed or is loading, so a missing source is not read as empty. */
export function SourceStates({
  results,
  refetching = false,
}: {
  results: Record<string, ResourceListResult<unknown>>;
  /** Also report a source as loading while it refreshes data it already has. */
  refetching?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      {Object.entries(results).map(([kind, r]) =>
        r.error ? (
          <ResourceErrorNotice key={kind} resource={kind} error={r.error} />
        ) : isResourceListLoading(r) || (refetching && r.isFetching) ? (
          <p key={kind}>
            {kind} · {t('Loading…')}
          </p>
        ) : null
      )}
    </>
  );
}

export function ResourceListState<T>({
  result,
  resource,
  empty,
  children,
}: {
  result: ResourceListResult<T>;
  resource: string;
  empty: string;
  children: (items: T[]) => ReactNode;
}) {
  const { t } = useTranslation();
  const { items, error } = scopedList(result);
  const hasData = !!items?.length;
  const showData = hasData && error?.status !== 401;

  return (
    <>
      {error && <ResourceErrorNotice error={error} resource={resource} hasData={showData} />}
      {showData
        ? children(items)
        : !error &&
          (isResourceListLoading(result) ? (
            <Loader title={t('Loading {{resource}}…', { resource })} />
          ) : (
            <p>{empty}</p>
          ))}
    </>
  );
}
