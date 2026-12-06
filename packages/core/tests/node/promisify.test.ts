import { describe, expect, it } from 'vitest';
import { promisify, promisifyCustom } from '../../src/node/util.js';

describe('util.promisify', () => {
  it('regression: resolves the first value when the callback supplies extra metadata (webpack resolver)', async () => {
    const resolve = (_req: string, cb: (e: Error | null, path?: string, meta?: object) => void) => cb(null, '/font.woff2', { descriptionFileData: {} });
    expect(await promisify(resolve)('./font')).toBe('/font.woff2');
  });

  it('resolves undefined when the callback supplies no result', async () => {
    expect(await promisify((cb: (e: null) => void) => cb(null))()).toBeUndefined();
  });

  it('rejects with the callback error', async () => {
    const failing = (cb: (e: Error) => void) => cb(new Error('boom'));
    await expect(promisify(failing)()).rejects.toThrow('boom');
  });

  it('preserves the receiver', async () => {
    const obj = { v: 7, get(cb: (e: null, v: number) => void) { cb(null, this.v); } };
    expect(await promisify(obj.get).call(obj)).toBe(7);
  });

  it('returns the custom promisified function when present', () => {
    const custom = async () => 1;
    const fn = Object.assign(() => undefined, { [promisifyCustom]: custom });
    expect(promisify(fn)).toBe(custom);
  });
});
