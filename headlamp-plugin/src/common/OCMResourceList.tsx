import { Utils } from '@kinvolk/headlamp-plugin/lib';
import {
  ResourceListView,
  type ResourceTableProps,
  SectionBox,
  SectionFilterHeader,
} from '@kinvolk/headlamp-plugin/lib/components/common';
import type { KubeObject } from '@kinvolk/headlamp-plugin/lib/k8s/cluster';
import { useMemo } from 'react';
import { useOCMPageConnections } from '../helpers';
import {
  accessLost,
  ResourceErrorNotice,
  type ResourceListResult,
  ResourceListState,
  scopedList,
  signedInItems,
} from './ResourceState';

const allNamespaces = { namespaces: new Set<string>() };

/** Preserve Headlamp's resource search for tables whose own query already defines their scope. */
export function filterScopedResource(item: KubeObject, search?: string) {
  return Utils.filterResource(item.jsonData, allNamespaces, search);
}

/** Headlamp caches cell values by row and uses metadata.uid as the row ID. */
export function useResourceRows<T extends KubeObject>(
  items: T[] | null,
  relatedList?: ResourceListResult<unknown>
) {
  const { clusterColumn } = useOCMPageConnections();
  // A connection can fail or recover without changing the list's items.
  return useMemo(() => {
    if (!items || (clusterColumn === 'cluster' && !relatedList)) return items;
    const seen = new Set<string>();
    const shared = new Set<string>();
    if (clusterColumn !== 'cluster') {
      for (const item of items) {
        const uid = item.metadata?.uid;
        if (!uid) continue;
        if (seen.has(uid)) shared.add(uid);
        seen.add(uid);
      }
    }
    return items.map((item): T => {
      // On collisions let Headlamp use its cluster/namespace/name key.
      // Only shadow metadata on the row. The watched object and jsonData keep the UID.
      if (shared.has(item.metadata?.uid)) {
        return Object.create(item, { metadata: { value: { ...item.metadata, uid: undefined } } });
      }
      // A new row refreshes cells derived from another watch, even at the same count.
      return relatedList ? Object.create(item) : item;
    });
  }, [items, clusterColumn, relatedList]);
}

/** A read-only list with Headlamp's filter and table controls, including during RBAC and empty states. */
export default function OCMResourceList<T extends KubeObject>({
  id,
  title,
  result: raw,
  relatedList,
  resource,
  empty,
  namespaced = false,
  columns,
}: {
  id: string;
  title: string;
  result: ResourceListResult<T>;
  relatedList?: ResourceListResult<unknown>;
  resource: string;
  empty: string;
  namespaced?: boolean;
  columns: ResourceTableProps<T>['columns'];
}) {
  const { clusterColumn, label } = useOCMPageConnections();
  const result = scopedList(raw);
  const rows = useResourceRows(signedInItems(result), relatedList);
  const headerProps = { noNamespaceFilter: !namespaced, titleSideActions: [] };
  const errors = result.errors?.length ? result.errors : result.error ? [result.error] : [];
  // Headlamp issues one LIST per namespace. Show the same access failure once per hub.
  const failures = new Map(
    errors.map(error => [
      JSON.stringify([error.cluster, error.status, accessLost(error) ? null : error.message]),
      error,
    ])
  );
  const notices = Array.from(failures, ([key, error]) => (
    <ResourceErrorNotice
      key={key}
      error={error}
      resource={
        error.cluster && !error.interrupted ? label(error.cluster) + ' / ' + resource : resource
      }
      hasData={!!rows?.length}
    />
  ));
  if (!rows?.length) {
    return (
      <SectionBox title={<SectionFilterHeader title={title} {...headerProps} />}>
        {notices.length ? (
          notices
        ) : (
          <ResourceListState result={result} resource={resource} empty={empty}>
            {() => null}
          </ResourceListState>
        )}
      </SectionBox>
    );
  }
  return (
    <ResourceListView<T>
      id={id}
      reflectInURL={id}
      title={title}
      data={rows}
      columns={columns.map(col => (col === 'cluster' ? clusterColumn : col))}
      headerProps={headerProps}
      filterFunction={namespaced ? undefined : filterScopedResource}
      enableRowActions={false}
      enableRowSelection={false}
    >
      {notices}
    </ResourceListView>
  );
}
