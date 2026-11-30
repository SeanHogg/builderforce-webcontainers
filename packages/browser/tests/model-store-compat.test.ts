import { describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { bytesPerParam, estimateWeightBytes } from '@seanhogg/builderforce-local-inference';
import { createIdbModelStore } from '@seanhogg/builderforce-local-inference/model-store';
import { bytesPerParam as mlBytesPerParam, estimateWeightBytes as mlEstimateWeightBytes } from '../src/ml.js';
import { createModelCacheSink } from '../src/residency/storageSink.js';

/**
 * The residency spill sink used to sit on a local IndexedDB `ModelCache` whose defaults were
 * db `bfwc-inference-models`, store `models`, version 1, values `{ ...entry, id, storedAt }`
 * keyed by `bfwc-resident:<id>`. The owner's store must read those same entries.
 */
function seedOldCacheEntry(factory: IDBFactory, key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = factory.open('bfwc-inference-models', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('models');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('models', 'readwrite');
      tx.objectStore('models').put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}

describe('model store storage compatibility', () => {
  it('regression: an entry written under the old db/store/key scheme is still found by the owner store', async () => {
    const factory = new IDBFactory();
    const bytes = new TextEncoder().encode('old-weights').buffer as ArrayBuffer;
    await seedOldCacheEntry(factory, 'bfwc-resident:m1', {
      id: 'bfwc-resident:m1',
      quantization: 'q4',
      paramsB: 1,
      bytes,
      size: bytes.byteLength,
      storedAt: 123,
    });

    const store = createIdbModelStore({ indexedDB: factory });
    const entry = await store.get('bfwc-resident:m1');
    expect(entry?.storedAt).toBe(123);
    expect(new Uint8Array(entry!.bytes)).toEqual(new TextEncoder().encode('old-weights'));
    expect(await store.keys()).toEqual(['bfwc-resident:m1']);
  });

  it('regression: the spill sink lists ids spilled by an earlier build', async () => {
    const factory = new IDBFactory();
    await seedOldCacheEntry(factory, 'bfwc-resident:layer-1', {
      id: 'bfwc-resident:layer-1',
      bytes: new ArrayBuffer(4),
      size: 4,
      storedAt: 1,
    });
    const sink = createModelCacheSink({ cache: createIdbModelStore({ indexedDB: factory }) });
    expect(await sink.keys()).toEqual(['layer-1']);
  });

  it('regression: ./ml re-exports the owner footprint helpers, not copies', () => {
    expect(mlBytesPerParam).toBe(bytesPerParam);
    expect(mlEstimateWeightBytes).toBe(estimateWeightBytes);
    expect(bytesPerParam('unknown')).toBe(0.5);
  });
});
