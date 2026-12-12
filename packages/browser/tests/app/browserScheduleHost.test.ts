/**
 * A page's schedule host: ONE Web Lock per application scope (of every tab that opens the application, one fires;
 * the next in line takes over when it lets go), cursors kept in storage, and no host at all without Web Locks.
 */
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { browserScheduleHost } from '../../src/app/browserScheduleHost.js';
import { fakeLocks } from '../databaseHelpers.js';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 50; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

function memoryStorage() {
  const values = new Map<string, string>();
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) };
}

const options = (scope: string, locks: ReturnType<typeof fakeLocks>, storage = memoryStorage()) => ({ scope, locks, storage, onError: () => undefined });

describe('browserScheduleHost', () => {
  it('lets one tab of an application hold the schedule lock; the next in line takes over when it lets go', async () => {
    const locks = fakeLocks();
    const first = await browserScheduleHost(options('["p","dev"]', locks));
    const second = await browserScheduleHost(options('["p","dev"]', locks));
    expect(first.lease.state.kind).toBe('owner');
    expect(second.lease.state.kind).toBe('owned-elsewhere');
    let promoted = false;
    second.lease.onOwner(() => (promoted = true));
    await first.release();
    await flush();
    expect(promoted).toBe(true);
    expect(second.lease.state.kind).toBe('owner');
    expect(first.lease.state.kind).toBe('owned-elsewhere');
    await second.release();
  });

  it('keeps one lock per scope: another application (or environment) fires on its own', async () => {
    const locks = fakeLocks();
    const dev = await browserScheduleHost(options('["p","dev"]', locks));
    const prod = await browserScheduleHost(options('["p","prod"]', locks));
    expect([dev.lease.state.kind, prod.lease.state.kind]).toEqual(['owner', 'owner']);
    await Promise.all([dev.release(), prod.release()]);
  });

  it('a later fencing token belongs to the new owner; the old holder\'s token no longer passes the fence', async () => {
    const locks = fakeLocks();
    const first = await browserScheduleHost(options('["fence"]', locks));
    const second = await browserScheduleHost(options('["fence"]', locks));
    const firstToken = first.lease.state.kind === 'owner' ? first.lease.state.fencingToken : -1;
    await first.release();
    await flush();
    expect(first.lease.assertFence(firstToken)).toBe(false);
    expect(second.lease.state).toEqual({ kind: 'owner', fencingToken: firstToken + 1 });
    await second.release();
  });

  it('keeps cursors in the given storage', async () => {
    const storage = memoryStorage();
    const host = await browserScheduleHost(options('["cursors"]', fakeLocks(), storage));
    expect(host.cursors.write('k', 7)).toBe(true);
    expect(host.cursors.read('k')).toBe(7);
    expect(storage.values.get('k')).toBe('7');
    await host.release();
  });

  it('refuses without Web Locks', async () => {
    vi.stubGlobal('navigator', {});
    try {
      await expect(browserScheduleHost({ scope: 'x', locks: undefined, storage: memoryStorage(), onError: () => undefined })).rejects.toThrow(/Web Locks/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
