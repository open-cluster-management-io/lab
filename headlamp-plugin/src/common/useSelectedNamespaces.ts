import type { FilterState } from '@kinvolk/headlamp-plugin/lib/redux/filterSlice';
import { useMemo } from 'react';
import { useSelector } from 'react-redux';

/** Scope a data-backed ResourceListView to the namespaces chosen in its Headlamp header. */
export function useSelectedNamespaces() {
  const namespaces = useSelector((state: { filter: FilterState }) => state.filter.namespaces);
  return useMemo(() => (namespaces.size ? [...namespaces] : undefined), [namespaces]);
}
