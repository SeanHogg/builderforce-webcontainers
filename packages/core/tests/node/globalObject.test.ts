/**
 * A process's global-object view, in a realm shared with the host: the view's own names shadow the
 * real global's, and installing them never runs a setter inherited from it.
 */
import { describe, expect, it } from 'vitest';
import { installGlobalObject } from '../../src/node/globalObject.js';

describe('installGlobalObject (shared-realm view)', () => {
  it('regression: an inherited accessor setter on globalThis is shadowed, never invoked', () => {
    const name = '__bfwc_synthetic_inherited_setter__';
    const calls: unknown[] = [];
    Object.defineProperty(globalThis, name, { get: () => 'host', set: (value) => void calls.push(value), configurable: true });
    try {
      const globals: Record<string, unknown> = { [name]: 'guest' };
      installGlobalObject(globals, false);
      const view = globals.globalThis as Record<string, unknown>;
      expect(calls).toEqual([]);
      expect(view[name]).toBe('guest');
      expect((globalThis as Record<string, unknown>)[name]).toBe('host');
    } finally {
      delete (globalThis as Record<string, unknown>)[name];
    }
  });

  it('regression: the host process and stdout stay the exact same objects', () => {
    const hostProcess = globalThis.process;
    const hostStdout = hostProcess.stdout;
    const guestProcess = { stdout: { write: () => true }, name: 'guest' };
    const globals: Record<string, unknown> = { process: guestProcess };
    installGlobalObject(globals, false);
    const view = globals.globalThis as Record<string, unknown>;
    expect(globalThis.process).toBe(hostProcess);
    expect(globalThis.process.stdout).toBe(hostStdout);
    expect(view.process).toBe(guestProcess);
  });

  it('regression: two views of one realm keep independent process objects', () => {
    const a: Record<string, unknown> = { process: { id: 'a' } };
    const b: Record<string, unknown> = { process: { id: 'b' } };
    installGlobalObject(a, false);
    installGlobalObject(b, false);
    expect((a.globalThis as { process: { id: string } }).process.id).toBe('a');
    expect((b.globalThis as { process: { id: string } }).process.id).toBe('b');
  });
});
