/**
 * A blocked Worker's `execSync` reaches the page as a `spawn-sync` message: the
 * relay runs it through the SAME spawn callback as any child, completes the
 * Worker's shared slot, and tracks the child so ending the spawner kills it.
 */
import { describe, expect, it } from 'vitest';
import { awaitSlot, type ChildHandle } from '@seanhogg/builderforce-webcontainers-core';
import { ChildRelay, isChildMessage } from '../src/node/childRelay.js';

function fakeChild() {
  const out: ((c: string | Uint8Array) => void)[] = [];
  let finish!: (code: number) => void;
  const exit = new Promise<number>((resolve) => (finish = resolve));
  const killed: string[] = [];
  const handle: ChildHandle = { pid: 7, onStdout: (l) => (out.push(l), () => undefined), onStderr: () => () => undefined, write: () => undefined, closeStdin: () => undefined, kill: (s) => void killed.push(s ?? 'SIGTERM'), exit };
  return { handle, emit: (s: string) => out.forEach((l) => l(s)), finish, killed };
}

describe('ChildRelay spawn-sync', () => {
  it('routes spawn-sync as a child message', () => {
    expect(isChildMessage({ type: 'spawn-sync' } as never)).toBe(true);
  });

  it('runs the request through the existing spawn callback and completes the slot', async () => {
    const child = fakeChild();
    const spawned: { command: string; args: string[]; cwd?: string }[] = [];
    const relay = new ChildRelay((command, args, options) => (spawned.push({ command, args, cwd: options.cwd }), child.handle), () => undefined);
    const slot = new SharedArrayBuffer(32 + 2 * 64);
    relay.receive({ type: 'spawn-sync', slot, request: { command: 'node', args: ['a.js'], cwd: '/p', maxBuffer: 64 } });
    child.emit('ok');
    child.finish(0);
    await child.handle.exit;
    await Promise.resolve();
    const outcome = awaitSlot(slot, Atomics, { command: 'node' });
    expect(spawned).toEqual([{ command: 'node', args: ['a.js'], cwd: '/p' }]);
    expect([outcome.status, new TextDecoder().decode(outcome.stdout)]).toEqual([0, 'ok']);
  });

  it('killAll ends a running sync child with its spawner', () => {
    const child = fakeChild();
    const relay = new ChildRelay(() => child.handle, () => undefined);
    relay.receive({ type: 'spawn-sync', slot: new SharedArrayBuffer(32 + 2 * 16), request: { command: 'sleep', args: [], maxBuffer: 16 } });
    relay.killAll('SIGTERM');
    expect(child.killed).toEqual(['SIGTERM']);
  });
});
