/** The extension registry of the PGlite loader: what it loads, what it refuses, and that core's list and the loader's agree. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { POSTGRES_EXTENSIONS } from '@seanhogg/builderforce-webcontainers-core/app';
import { PGLITE_EXTENSIONS, pgliteFrom } from '../src/database/pgliteLoader.js';

describe('PGlite extensions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bfwc-pglite-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  // Stand-in modules: `create` hands back the options it was given; the extension module exports `vector`.
  writeFileSync(join(dir, 'index.js'), 'export const PGlite = { create: async (options) => ({ options }) };');
  writeFileSync(join(dir, 'vector.js'), "export const vector = { name: 'stand-in vector' };");
  const open = pgliteFrom(pathToFileURL(join(dir, 'index.js')).href, { vector: pathToFileURL(join(dir, 'vector.js')).href });
  const optionsOf = async (extensions?: string[]) => ((await open({ dataDir: 'memory://', extensions })) as unknown as { options: Record<string, unknown> }).options;

  it('has a loader for every extension the manifest accepts, and no other', () => {
    expect(Object.keys(PGLITE_EXTENSIONS).sort()).toEqual([...POSTGRES_EXTENSIONS].sort());
  });

  it('opens PGlite with each requested extension, imported from its own module', async () => {
    expect(await optionsOf(['vector'])).toEqual({ dataDir: 'memory://', extensions: { vector: { name: 'stand-in vector' } } });
  });

  it('passes no extensions option when none is asked for', async () => {
    expect(await optionsOf()).toEqual({ dataDir: 'memory://' });
  });

  it('refuses an extension it has no loader for, naming the ones it has', async () => {
    await expect(optionsOf(['postgis'])).rejects.toThrow(/no "postgis" extension here\. Available: vector\./);
  });
});
