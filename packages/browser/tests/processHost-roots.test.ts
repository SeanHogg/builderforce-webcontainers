/** The process host's service directories: declared before a spawn, kept by `killApplication`, dropped by `forgetServiceRoots`; `killApplication` also releases the application's views. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem, mountSnapshot, type SecurityContext, type VfsSnapshot } from '@seanhogg/builderforce-webcontainers-core';
import { ProcessHost, type WorkerLike } from '../src/node/processHost.js';
import type { HostToWorker } from '../src/node/protocol.js';

const A: SecurityContext = { applicationId: 'app:a', serviceId: 'web' };
const B: SecurityContext = { applicationId: 'app:b', serviceId: 'api' };

function host(files: Record<string, string>) {
  const fs = new VirtualFileSystem();
  fs.writeTree(files);
  const received: HostToWorker[][] = [];
  const createWorker = (): WorkerLike => {
    const log: HostToWorker[] = [];
    received.push(log);
    return { onmessage: null, onerror: null, postMessage: (message) => void log.push(structuredClone(message) as HostToWorker), terminate: () => undefined };
  };
  const processes = new ProcessHost({ fs, cwd: '/ws', createWorker, previewOrigin: 'https://app.test', previewBase: '/__bfwc/p1/', packageCache: true, warmWorker: false });
  /** What the process spawned last was given of the file system. */
  const lastMount = () => {
    const start = received[received.length - 1]!.find((m): m is Extract<HostToWorker, { type: 'start' }> => m.type === 'start')!;
    const mirror = new VirtualFileSystem();
    mountSnapshot(mirror, start.snapshot as VfsSnapshot);
    return mirror;
  };
  return { fs, processes, lastMount };
}

const FILES = { 'ws/apps/a/package.json': '{}', 'ws/apps/b/.env': 'B=1', 'ws/apps/b/package.json': '{}', 'ws/package.json': '{}' };

describe('declared service directories (ProcessHost)', () => {
  it('regression: B\'s directory, declared but not spawned, is cut out of a process rooted above it', () => {
    const control = host(FILES);
    control.processes.spawnChild('node', [], { identity: A, cwd: '/ws/apps' });
    expect(control.lastMount().exists('/ws/apps/b/.env')).toBe(true); // without a declaration it depends on spawn order

    const declared = host(FILES);
    declared.processes.declareServiceRoots('app:b', ['/ws/apps/b']);
    declared.processes.spawnChild('node', [], { identity: A, cwd: '/ws/apps' });
    expect(declared.lastMount().exists('/ws/apps/b/.env')).toBe(false);
  });

  it('regression: killApplication keeps the directories known; forgetServiceRoots lets them go', () => {
    const { processes, lastMount } = host(FILES);
    processes.spawnChild('node', [], { identity: B, cwd: '/ws/apps/b' });
    processes.killApplication('app:b');
    processes.spawnChild('node', [], { identity: A, cwd: '/ws/apps' });
    expect(lastMount().exists('/ws/apps/b/.env')).toBe(false);

    processes.killApplication('app:a');
    processes.forgetServiceRoots('app:b');
    processes.spawnChild('node', [], { identity: A, cwd: '/ws/apps' });
    expect(lastMount().exists('/ws/apps/b/.env')).toBe(true);
  });

  it('regression: killApplication releases the application\'s views, so a restart reads its manifest again', () => {
    const { fs, processes, lastMount } = host({ ...FILES, 'ws/apps/a/package.json': '{}', 'ws/packages/late/package.json': '{}' });
    processes.spawnChild('node', [], { identity: A, cwd: '/ws/apps/a' });
    fs.writeFile('/ws/apps/a/package.json', JSON.stringify({ dependencies: { late: 'link:../../packages/late' } }));
    processes.killApplication('app:a');
    processes.spawnChild('node', [], { identity: A, cwd: '/ws/apps/a' });
    expect(lastMount().exists('/ws/packages/late/package.json')).toBe(true);
  });
});
