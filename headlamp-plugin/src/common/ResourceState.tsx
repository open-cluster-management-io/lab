import { useTranslation } from '@kinvolk/headlamp-plugin/lib';
import { Loader } from '@kinvolk/headlamp-plugin/lib/components/common';
import { Alert } from '@mui/material';
import type { ReactNode } from 'react';

export interface ResourceError {
  status?: number;
  message: string;
}

export interface ResourceListResult<T> {
  items: T[] | null;
  error: ResourceError | null;
  isFetching?: boolean;
}

/** Headlamp can return an empty array before every request finishes. */
export function isResourceListLoading({
  items,
  isFetching = false,
}: ResourceListResult<unknown>): boolean {
  return items === null || (items.length === 0 && isFetching);
}

export type HubListState = 'unavailable' | 'loading' | 'ready';

type HubListResult = ResourceListResult<unknown> & {
  clusterResults?: Record<
    string,
    { error?: ResourceError | null; isSuccess?: boolean } | undefined
  >;
  errors?: (ResourceError & { cluster?: string })[] | null;
};

/** The error that one connection contributed to a multi-cluster list, if any. */
export function hubListError(result: HubListResult, cluster: string) {
  return (
    result.clusterResults?.[cluster]?.error ??
    result.errors?.find(e => e.cluster === cluster) ??
    (result.clusterResults ? null : result.error)
  );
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
  const { items, error } = result;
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
