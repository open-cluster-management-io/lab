import { ApiProxy } from '@kinvolk/headlamp-plugin/lib';
import { Collection, collectionPath } from './discovery';
import { MetadataScanner } from './metadataScanner';
import { isTransientRead, list, ResourceObject } from './resources';

export interface CollectionState {
  items: ResourceObject[];
  error?: string;
  loaded: boolean;
  reconnecting?: string;
}

/** Relist after a lost connection or expired resourceVersion. Every callback belongs to one subscription. */
export function watchCollection(
  c: Collection,
  publish: (state: CollectionState) => void,
  scanner?: MetadataScanner,
  scanning?: (active: boolean) => void
) {
  const path = collectionPath(c);
  const query = new URLSearchParams();
  if (c.name) query.set('fieldSelector', 'metadata.name=' + c.name);
  if (c.labelSelector) query.set('labelSelector', c.labelSelector);
  const metadataOnly = c.metadataOnly || (c.type.group === '' && c.type.kind === 'Secret');
  const controller = new AbortController();
  const read = (
    url: string,
    representation: 'PartialObjectMetadataList' | 'PartialObjectMetadata'
  ) =>
    ApiProxy.clusterRequest(url, {
      cluster: c.cluster,
      signal: controller.signal,
      autoLogoutOnAuthError: false,
      headers: metadataOnly
        ? { Accept: 'application/json;as=' + representation + ';g=meta.k8s.io;v=v1' }
        : undefined,
    });
  let socket: { cancel: () => void } | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let generation = 0;
  let retryDelay = 1000;
  let lastItems: ResourceObject[] | undefined;
  function publishItems(items: ResourceObject[]) {
    lastItems = items;
    publish({ items, loaded: true });
  }

  function schedule(delay: number) {
    ++generation;
    socket?.cancel();
    clearTimeout(timer);
    if (!controller.signal.aborted) timer = setTimeout(relist, delay);
  }
  async function relist() {
    const current = ++generation;
    const active = () => current === generation && !controller.signal.aborted;
    const items = new Map<string, ResourceObject>();
    const send = () => publishItems([...items.values()]);
    function failed(error: { status?: number; message?: string; reason?: string }) {
      if (!active()) return;
      const message = [error.status, error.reason || error.message || 'Connection lost']
        .filter(Boolean)
        .join(' ');
      if (isTransientRead(error.status) && lastItems) {
        publish({ items: lastItems, loaded: true, reconnecting: message });
      } else {
        lastItems = undefined;
        publish({ items: [], loaded: false, error: message });
      }
      const retry =
        error.status === 403 || error.status === 401 || error.status === 406 ? 60000 : retryDelay;
      if (!scanner) schedule(retry);
      retryDelay = Math.min(30000, retryDelay * 2);
    }
    try {
      const previous = new Map(lastItems?.map(item => [item.metadata.uid, item]));
      const page = new URLSearchParams(query);
      page.set('limit', '500');
      let rv: string;
      do {
        const result = await read(path + '?' + page, 'PartialObjectMetadataList');
        if (!active()) return;
        for (const obj of list<ResourceObject>(result.items))
          if (obj.metadata?.uid) {
            const old = previous.get(obj.metadata.uid);
            items.set(
              obj.metadata.uid,
              old &&
                old.metadata.resourceVersion &&
                old.metadata.resourceVersion === obj.metadata.resourceVersion
                ? old
                : obj
            );
          }
        rv = result.metadata.resourceVersion;
        page.set('continue', result.metadata.continue || '');
      } while (page.get('continue'));
      send();
      if (metadataOnly || c.type.watchable === false) {
        // WebSocket upgrades cannot negotiate PartialObjectMetadata. Only matched
        // resources get full-object watches, and Secrets always stay metadata-only.
        if (!scanner) schedule(60000);
        return;
      }
      const watch = new URLSearchParams(query);
      watch.set('watch', '1');
      watch.set('resourceVersion', rv);
      // Renew before the server timeout. Headlamp also calls failCb on a normal remote close.
      const timeoutSeconds = 280;
      watch.set('timeoutSeconds', String(timeoutSeconds));
      timer = setTimeout(() => {
        if (!active()) return;
        retryDelay = 1000;
        schedule(0);
      }, (timeoutSeconds - 5) * 1000);
      socket = ApiProxy.stream(
        path + '?' + watch,
        (event: { type: string; object: ResourceObject }) => {
          if (!active()) return;
          const { type, object } = event;
          if (type === 'ERROR') {
            failed({ status: object.code, reason: object.reason });
            return;
          }
          // connectCb runs before the WebSocket handshake. A delivered event proves recovery.
          retryDelay = 1000;
          if (!object?.metadata?.uid) return;
          if (type === 'DELETED') items.delete(object.metadata.uid);
          else if (type === 'ADDED' || type === 'MODIFIED') items.set(object.metadata.uid, object);
          else return;
          send();
        },
        {
          cluster: c.cluster,
          isJson: true,
          reconnectOnFailure: false,
          failCb: () => failed({ message: 'Watch disconnected' }),
        }
      );
    } catch (err) {
      // RBAC may grant get on this particular name without allowing a list.
      if (active() && c.name && err?.status === 403) {
        try {
          const object = await read(
            path + '/' + encodeURIComponent(c.name),
            'PartialObjectMetadata'
          );
          if (active()) {
            publishItems([object]);
            schedule(60000);
          }
        } catch (getError) {
          if (!active()) return;
          if (getError?.status === 404) {
            publishItems([]);
            schedule(60000);
          } else failed(getError);
        }
        return;
      }
      failed(err);
    }
  }
  const stopScan = scanner?.subscribe(async () => {
    scanning?.(true);
    try {
      await relist();
    } finally {
      scanning?.(false);
    }
  });
  if (!scanner) void relist();
  return () => {
    stopScan?.();
    ++generation;
    controller.abort();
    clearTimeout(timer);
    socket?.cancel();
  };
}
