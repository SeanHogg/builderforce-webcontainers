import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs hook module, no type declarations
import { resolve } from './cacheBustHooks.mjs';

const DIST = 'file:///repo/packages/browser/dist/launcher.js';
const TAGGED_PARENT = 'file:///repo/packages/browser/dist/index.js?bfwc-g=3';
const next = (url: string) => (_s: string, _c: unknown) => ({ url, format: 'module' });
const nextAsync = (url: string) => (_s: string, _c: unknown) => Promise.resolve({ url, format: 'module' });

describe('cacheBustHooks resolve', () => {
  it('regression: tags a dist URL with the parent generation (sync registerHooks path)', () => {
    const out = resolve('./launcher.js', { parentURL: TAGGED_PARENT }, next(DIST));
    expect(out.url).toBe(`${DIST}?bfwc-g=3`);
    expect(out.format).toBe('module');
  });

  it('regression: each generation tags its children with its own number (1, then 2), never "null"', () => {
    const parent = (n: number) => `file:///repo/packages/browser/dist/index.js?bfwc-g=${n}`;
    expect(resolve('./launcher.js', { parentURL: parent(1) }, next(DIST)).url).toBe(`${DIST}?bfwc-g=1`);
    expect(resolve('./launcher.js', { parentURL: parent(2) }, next(DIST)).url).toBe(`${DIST}?bfwc-g=2`);
  });

  it('regression: core dist files are versioned too, so a rebuilt core is a fresh import', () => {
    const core = 'file:///repo/packages/core/dist/app/index.js';
    expect(resolve('@core', { parentURL: TAGGED_PARENT }, next(core)).url).toBe(`${core}?bfwc-g=3`);
  });

  it('leaves non-dist URLs alone', () => {
    const url = 'file:///repo/node_modules/foo/index.js';
    expect(resolve('foo', { parentURL: TAGGED_PARENT }, next(url)).url).toBe(url);
  });

  it('leaves URLs alone when the parent is untagged or missing', () => {
    expect(resolve('./launcher.js', { parentURL: 'file:///repo/packages/browser/dist/index.js' }, next(DIST)).url).toBe(DIST);
    expect(resolve('./launcher.js', {}, next(DIST)).url).toBe(DIST);
  });

  it('leaves already-tagged URLs alone', () => {
    const tagged = `${DIST}?bfwc-g=1`;
    expect(resolve('./launcher.js', { parentURL: TAGGED_PARENT }, next(tagged)).url).toBe(tagged);
  });

  it('leaves non-file URLs alone', () => {
    const url = 'node:fs';
    expect(resolve('node:fs', { parentURL: TAGGED_PARENT }, next(url)).url).toBe(url);
  });

  it('regression: the thenable (legacy off-thread register) path yields the same result', async () => {
    const sync = resolve('./launcher.js', { parentURL: TAGGED_PARENT }, next(DIST));
    const pending = resolve('./launcher.js', { parentURL: TAGGED_PARENT }, nextAsync(DIST));
    expect(typeof pending.then).toBe('function');
    expect(await pending).toEqual(sync);
  });
});
