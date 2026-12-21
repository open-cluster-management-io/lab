import { namespaceScopes } from '../common/namespaces';
import type { Collection, ResourceCatalog } from './discovery';
import { localReferences } from './references';
import type { ObservedCollection } from './resourceGraph';
import { isInventoryResource, MapResource, ObjectRef } from './resources';

export function ownershipCollections(
  cluster: string,
  catalog: ResourceCatalog,
  namespaces: string[]
): Collection[] {
  if (!catalog.types.some(isInventoryResource)) return [];
  // API discovery cannot say which arbitrary third-party kind an OCM controller owns.
  // Read only metadata until an owner UID or a controller-defined label identifies a dependent.
  return catalog.types
    .filter(t => !isInventoryResource(t))
    .flatMap(type =>
      namespaceScopes(type.namespaced ? namespaces : []).map(namespace => ({
        cluster,
        type,
        namespace,
        metadataOnly: true,
      }))
    );
}

export function indexDependents(collections: Iterable<ObservedCollection>) {
  const index = new Map<string, { ref: ObjectRef; relation: string }[]>();
  // Owner references name their parent by UID, labels and annotations by namespace.
  const key = (cluster: string, group: string, kind: string, name: string, scope: string) =>
    [cluster, group, kind, name, scope].join('/');
  for (const { items, request } of collections) {
    if (!request.metadataOnly) continue;
    const { cluster, type } = request;
    for (const object of items) {
      const { name, namespace, uid } = object.metadata;
      const ref = { group: type.group, kind: type.kind, name, namespace, uid };
      // topology.ts applies the same rules to the live object before connecting it.
      for (const parent of localReferences({ cluster, type, object })) {
        if (!parent.incoming) continue;
        const scope = parent.uid || parent.namespace;
        const id = key(cluster, parent.group, parent.kind, parent.name, scope);
        if (!index.has(id)) index.set(id, []);
        index.get(id).push({ ref, relation: parent.relation });
      }
    }
  }
  return ({ cluster, type, object }: MapResource) => {
    const { namespace, name, uid } = object.metadata;
    return [uid, namespace].flatMap(
      scope => index.get(key(cluster, type.group, type.kind, name, scope)) ?? []
    );
  };
}
