import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { createContainerStore } from '../../src/containers/index.js';

const KEY = { projectId: 'p', specProjectId: 's', serviceId: 'cache' };

describe('the container store', () => {
  it('keeps each service’s volumes to itself', async () => {
    const store = createContainerStore(new IDBFactory());
    await store.saveVolume(KEY, 'data', Uint8Array.of(1, 2));
    expect(await store.volumes(KEY, ['data', 'never'])).toEqual({ data: Uint8Array.of(1, 2) });
    expect(await store.volumes({ ...KEY, projectId: 'other' }, ['data'])).toEqual({});
  });

  it('keeps the last build, for the same inputs only', async () => {
    const store = createContainerStore(new IDBFactory());
    const image = { settings: { Cmd: ['sh'] }, archive: Uint8Array.of(3) };
    await store.saveBuild(KEY, 'hash', image);
    expect(await store.build(KEY, 'hash')).toEqual(image);
    expect(await store.build(KEY, 'other')).toBeUndefined();
  });
});
