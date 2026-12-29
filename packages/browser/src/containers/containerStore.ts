/**
 * What outlives a container, in IndexedDB on the page's origin: its volumes, and the image last built from its Dockerfile.
 * Keyed by the host's project, the application's and the service, so one project's containers never see another's files.
 */
import { lazyIdbStore } from '@seanhogg/builderforce-memory/idb';
import type { BuiltImageFiles } from './protocol.js';

export interface ContainerKey {
  /** The host's project id. */
  projectId: string;
  /** The application's spec `projectId`. */
  specProjectId: string;
  serviceId: string;
}

export interface ContainerStore {
  /** Each named volume's archive; one never saved is absent. */
  volumes(key: ContainerKey, names: readonly string[]): Promise<Record<string, Uint8Array>>;
  saveVolume(key: ContainerKey, name: string, archive: Uint8Array): Promise<void>;
  /** The last build, when its inputs had this hash. */
  build(key: ContainerKey, inputHash: string): Promise<BuiltImageFiles | undefined>;
  saveBuild(key: ContainerKey, inputHash: string, image: BuiltImageFiles): Promise<void>;
}

const DATABASE = { dbName: 'bfwc-containers', storeName: 'files', version: 1 };

const partsOf = ({ projectId, specProjectId, serviceId }: ContainerKey) => [projectId, specProjectId, serviceId];
const volumeKey = (key: ContainerKey, name: string): IDBValidKey => ['volume', ...partsOf(key), name];
const buildKey = (key: ContainerKey): IDBValidKey => ['build', ...partsOf(key)];

/** The one string form of a container's key: its lease is named after it. */
export const containerKeyId = (key: ContainerKey): string => `container:${JSON.stringify(partsOf(key))}`;

export function createContainerStore(factory: IDBFactory | undefined = globalThis.indexedDB): ContainerStore {
  const open = lazyIdbStore(factory, DATABASE);
  const required = async () => {
    const store = await open();
    if (!store) throw new Error('Container storage (IndexedDB) is unavailable in this browser window.');
    return store;
  };
  return {
    async volumes(key, names) {
      if (names.length === 0) return {};
      const store = await required();
      const found: Record<string, Uint8Array> = {};
      // One transaction, so the volumes are of one moment.
      await store.run('readonly', (files) => {
        const requests = names.map((name) => {
          const request = files.get(volumeKey(key, name)) as IDBRequest<Uint8Array | undefined>;
          request.addEventListener('success', () => {
            if (request.result) found[name] = request.result;
          });
          return request;
        });
        return requests.at(-1)!;
      });
      return found;
    },
    async saveVolume(key, name, archive) {
      const store = await required();
      await store.run('readwrite', (files) => files.put(archive, volumeKey(key, name)));
    },
    async build(key, inputHash) {
      const store = await required();
      const kept = await store.run('readonly', (files) => files.get(buildKey(key)) as IDBRequest<{ inputHash: string; image: BuiltImageFiles } | undefined>);
      return kept?.inputHash === inputHash ? kept.image : undefined;
    },
    async saveBuild(key, inputHash, image) {
      const store = await required();
      await store.run('readwrite', (files) => files.put({ inputHash, image }, buildKey(key)));
    },
  };
}
