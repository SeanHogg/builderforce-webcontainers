import { describe, expect, it, vi } from 'vitest';
import { requestPersistentStorage } from '../src/shared/storagePersistence.js';

describe('requestPersistentStorage', () => {
  it('reports storage the browser already keeps without asking again', async () => {
    const persist = vi.fn(async () => true);
    expect(await requestPersistentStorage({ persisted: async () => true, persist })).toBe('persisted');
    expect(persist).not.toHaveBeenCalled();
  });

  it('asks, and reports a refusal as best-effort storage', async () => {
    expect(await requestPersistentStorage({ persisted: async () => false, persist: async () => true })).toBe('persisted');
    expect(await requestPersistentStorage({ persisted: async () => false, persist: async () => false })).toBe('best-effort');
  });

  it('never throws: no StorageManager, or one that throws, is unavailable', async () => {
    expect(await requestPersistentStorage(undefined)).toBe('unavailable');
    expect(await requestPersistentStorage({ persisted: async () => false, persist: async () => { throw new Error('blocked'); } })).toBe('unavailable');
  });
});
