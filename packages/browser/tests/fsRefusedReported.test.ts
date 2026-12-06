/**
 * A file operation the runtime refuses (an application process writing outside its service directory) is put back in the
 * process's mirror. That is reported to the service's log, once, so the process's later ENOENT is never the only trace.
 */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem, type SecurityContext } from '@seanhogg/builderforce-webcontainers-core';
import { ProcessHost } from '../src/node/processHost.js';
import { refusedFileMessage } from '../src/node/processIdentity.js';
import { fakeWorker, readAll } from './helpers.js';

const WS = '/home/project';

describe('refusedFileMessage', () => {
  it('says what was refused, why, and that the change was undone', () => {
    expect(refusedFileMessage('mkdir', '/home/user/.cache', 'fs.outside_app')).toBe(
      'The runtime refused mkdir /home/user/.cache (fs.outside_app): an application process writes only inside its own service directory. The change was undone, so the process will not find it.');
    expect(refusedFileMessage('write', `${WS}/package.json`, 'fs.protected_path')).toMatch(/read-only to applications/);
    expect(refusedFileMessage('write', '/x', 'fs.invalid_op')).toMatch(/not one the runtime accepts/);
  });
});

describe('a refused file operation reaches the service log', () => {
  it('regression: a mkdir outside the service directory that later reads as ENOENT is told to the log, once per path', async () => {
    const fs = new VirtualFileSystem();
    fs.writeFile(`${WS}/frontend/package.json`, '{}');
    const warnings: Array<[SecurityContext, string]> = [];
    const processes = new ProcessHost({ fs, cwd: WS, createWorker: fakeWorker, previewOrigin: 'https://app.test', previewBase: '/__bfwc/p1/', security: { onWarning: (context, message) => warnings.push([context, message]) } });
    processes.declareServiceRoots('app:a', [`${WS}/frontend`]);
    // What Next.js does before it downloads its WebAssembly compiler: make a cache directory in HOME, then (later) write into it.
    const script = `const fs = require('fs'); fs.mkdirSync('/home/user/.cache/next-swc', { recursive: true }); fs.mkdirSync('/home/user/.cache/next-swc', { recursive: true });
      setTimeout(() => { try { fs.writeFileSync('/home/user/.cache/next-swc/a', '1'); console.log('written'); } catch (error) { console.log(error.code); } }, 300);`;
    const proc = processes.run('node', ['-e', script], { identity: { applicationId: 'app:a', serviceId: 'web' }, cwd: `${WS}/frontend` });
    expect(await readAll(proc.combinedOutput)).toBe('ENOENT\n');
    const told = warnings.filter(([, message]) => message.startsWith('The runtime refused mkdir /home/user/.cache/next-swc '));
    expect(told).toHaveLength(1);
    expect(told[0]![0]).toMatchObject({ applicationId: 'app:a', serviceId: 'web' });
    expect(told[0]![1]).toMatch(/\(fs\.outside_app\)/);
  });
});
