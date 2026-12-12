import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { startLocalLauncher } from './localLauncher';

const fakeModule = (seen: { storeDir?: string }, closeError?: Error) =>
  ({
    loadModule: async () => ({
      createLocalLauncher: async (options: { tls: { storeDir: string } }) => {
        seen.storeDir = options.tls.storeDir;
        return { url: 'https://localhost:1/#token=abc', port: 1, environment: {}, close: async () => { if (closeError) throw closeError; } };
      },
    }),
  }) as never;

describe('startLocalLauncher', () => {
  it('regression: close() removes the tls store dir it created', async () => {
    const seen: { storeDir?: string } = {};
    const started = await startLocalLauncher({ files: { 'a.txt': 'x' } }, fakeModule(seen));
    expect(existsSync(seen.storeDir!)).toBe(true);
    expect(existsSync(started.dir)).toBe(true);
    await started.close();
    expect(existsSync(seen.storeDir!)).toBe(false);
    expect(existsSync(started.dir)).toBe(false);
  });

  it('regression: the temp dirs go even when the launcher\'s own close() throws', async () => {
    const seen: { storeDir?: string } = {};
    const started = await startLocalLauncher({ files: { 'a.txt': 'x' } }, fakeModule(seen, new Error('close failed')));
    await expect(started.close()).rejects.toThrow('close failed');
    expect(existsSync(seen.storeDir!)).toBe(false);
  });

  it('regression: a persistent CA uses defaultCaStoreDir() and close() never removes it; a throwaway one is removed', async () => {
    const persistentDir = mkdtempSync(join(tmpdir(), 'bfwc-test-persistent-ca-'));
    try {
      const seen: { storeDir?: string } = {};
      const module = {
        loadModule: async () => ({
          defaultCaStoreDir: () => persistentDir,
          createLocalLauncher: async (options: { tls: { storeDir: string } }) => {
            seen.storeDir = options.tls.storeDir;
            return { url: 'https://localhost:1/#token=abc', port: 1, environment: {}, close: async () => {} };
          },
        }),
      } as never;
      const persistent = await startLocalLauncher({ files: { 'a.txt': 'x' }, ca: 'persistent' }, module);
      expect(seen.storeDir).toBe(persistentDir);
      await persistent.close();
      expect(existsSync(persistentDir)).toBe(true);

      const throwaway = await startLocalLauncher({ files: { 'a.txt': 'x' }, ca: 'throwaway' }, module);
      expect(seen.storeDir).not.toBe(persistentDir);
      expect(existsSync(seen.storeDir!)).toBe(true);
      await throwaway.close();
      expect(existsSync(seen.storeDir!)).toBe(false);
    } finally {
      rmSync(persistentDir, { recursive: true, force: true });
    }
  });

  it('never deletes an existing projectDir', async () => {
    const seen: { storeDir?: string } = {};
    const started = await startLocalLauncher({ projectDir: process.cwd() }, fakeModule(seen));
    await started.close();
    expect(existsSync(process.cwd())).toBe(true);
    expect(started.token).toBe('abc');
  });
});
