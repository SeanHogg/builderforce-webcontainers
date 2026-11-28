import { describe, expect, it } from 'vitest';
import { VfsSnapshots, VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import type { WorkerLike } from '../src/node/processHost.js';
import { WorkerSupply } from '../src/node/workerSupply.js';
import { host, readAll } from './helpers.js';

/** A Worker double that records what it was sent and lets the test answer for it. */
function recordingWorker() {
  const sent: unknown[] = [];
  const state = { terminated: false };
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage: (message) => void sent.push(message),
    terminate: () => void (state.terminated = true),
  };
  return { worker, sent, state };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function supplyOver(fs: VirtualFileSystem, snapshotOptions?: ConstructorParameters<typeof VfsSnapshots>[1]) {
  const made: Array<ReturnType<typeof recordingWorker>> = [];
  const snapshots = new VfsSnapshots(fs, snapshotOptions);
  const supply = new WorkerSupply(() => {
    const entry = recordingWorker();
    made.push(entry);
    return entry.worker;
  }, snapshots, true);
  return { supply, made, snapshots };
}

describe('the warm spare lets go of what it was primed with', () => {
  it('regression: dispose terminates the spare and cuts its handlers, which close over the spare', async () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.txt', 'a');
    const { supply, made } = supplyOver(fs);
    supply.take(); // a cold spawn; a spare is primed after it
    await settle();
    expect(made).toHaveLength(2);
    const spare = made[1]!;
    expect((spare.sent[0] as { type: string }).type).toBe('prime');
    expect(spare.worker.onmessage).not.toBeNull();
    supply.dispose();
    expect(spare.state.terminated).toBe(true);
    expect(spare.worker.onmessage).toBeNull();
    expect(spare.worker.onerror).toBeNull();
  });

  it('regression: a spare that fell behind the journal is terminated and cut loose before the spawn starts cold', async () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.txt', 'a');
    const { supply, made } = supplyOver(fs, { maxDeltaOps: 2 });
    supply.take();
    await settle();
    const spare = made[1]!;
    spare.worker.onmessage?.({ data: { type: 'primed' } });
    for (let i = 0; i < 5; i++) fs.writeFile(`/f${i}.txt`, String(i)); // more ops than a delta may carry
    const taken = supply.take();
    expect(spare.state.terminated).toBe(true);
    expect(spare.worker.onmessage).toBeNull();
    expect(spare.worker.onerror).toBeNull();
    expect(taken.worker).not.toBe(spare.worker);
    expect(supply.warmStarts).toBe(0);
    supply.dispose();
  });

  it('a spare that is taken is handed over live: the handlers that watched it prime are the only ones cut', async () => {
    const fs = new VirtualFileSystem();
    fs.writeFile('/a.txt', 'a');
    const { supply, made } = supplyOver(fs);
    supply.take();
    await settle();
    const spare = made[1]!;
    spare.worker.onmessage?.({ data: { type: 'primed' } });
    const taken = supply.take();
    expect(taken.worker).toBe(spare.worker);
    expect(spare.state.terminated).toBe(false);
    expect(supply.warmStarts).toBe(1);
    supply.dispose();
  });
});

describe('a process that read every file of a mounted pack', () => {
  it('regression: still runs and sees its files (the pack is released behind it, not under it)', async () => {
    const { fs, processes } = host({ 'a.txt': 'one', 'b.txt': 'two' });
    fs.writeFile('/c.bin', new Uint8Array([1, 2, 3]));
    const proc = processes.run('node', ['-e', `const fs = require('fs'); for (const f of ['a.txt', 'b.txt', 'c.bin']) fs.readFileSync('/' + f); fs.writeFileSync('/a.txt', 'edited'); console.log(fs.readFileSync('/a.txt', 'utf8'), fs.readFileSync('/b.txt', 'utf8'), fs.readdirSync('/').filter((n) => /\\.(txt|bin)$/.test(n)).sort().join(','), fs.existsSync('/c.bin'))`]);
    expect(await readAll(proc.combinedOutput)).toBe('edited two a.txt,b.txt,c.bin true\n');
    expect(await proc.wait()).toBe(0);
    processes.dispose();
  });
});
