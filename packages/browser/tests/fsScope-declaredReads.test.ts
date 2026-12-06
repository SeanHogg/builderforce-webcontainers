/**
 * A service's declared `reads` (the manifest's `services.<id>.reads`): paths beside its directory it reads, as a monorepo's
 * service reads the root `scripts/`. They go through the linked-package policy, so they are read-only, a secret file inside
 * one stays hidden, and one inside another service's directory grants nothing.
 */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { ProcessIdentities } from '../src/node/processIdentity.js';
import { ProcessHost } from '../src/node/processHost.js';
import { fakeWorker, readAll } from './helpers.js';

const WS = '/home/project';
const identity = (serviceId: string, applicationId = 'app:a') => ({ identity: { applicationId, serviceId } });
const write = (path: string) => ({ op: 'write' as const, path, content: 'x' });

function identities(reads: string[] = [`${WS}/scripts/lib`]): ProcessIdentities {
  const fs = new VirtualFileSystem();
  for (const path of ['frontend/next.config.js', 'scripts/lib/dotnetBundleRepair.json', 'scripts/lib/.env', 'scripts/lib/nested/.npmrc', 'scripts/other.js', 'docs/readme.md', 'api/src/index.js']) fs.writeFile(`${WS}/${path}`, '{}');
  const all = new ProcessIdentities(WS, {}, fs);
  all.declareRoots('app:a', [`${WS}/frontend`, `${WS}/api`]);
  all.declareReads('app:a', `${WS}/frontend`, reads);
  return all;
}

describe('declared reads', () => {
  it('regression: web reads ../scripts/lib/dotnetBundleRepair.json (what its next.config.js requires) once /scripts/lib is declared', () => {
    const { view } = identities().admit(identity('web'), `${WS}/frontend`);
    expect(view?.visible(`${WS}/scripts/lib/dotnetBundleRepair.json`)).toBe(true);
    expect(view?.visible(`${WS}/scripts`)).toBe(true); // the directories above it, as directories
  });

  it('without the declaration the file stays hidden', () => {
    const { view } = identities([]).admit(identity('web'), `${WS}/frontend`);
    expect(view?.visible(`${WS}/scripts/lib/dotnetBundleRepair.json`)).toBe(false);
  });

  it('a declared read is readable and not writable', () => {
    const { view } = identities().admit(identity('web'), `${WS}/frontend`);
    expect(view?.visible(`${WS}/scripts/lib/dotnetBundleRepair.json`)).toBe(true);
    expect(view?.judge(write(`${WS}/scripts/lib/dotnetBundleRepair.json`))).toMatchObject({ allow: false, reason: 'fs.outside_app' });
    expect(view?.judge({ op: 'remove', path: `${WS}/scripts/lib` })).toMatchObject({ allow: false });
  });

  it('an undeclared sibling is still hidden: the rest of scripts/, another directory, and the other service', () => {
    const { view } = identities().admit(identity('web'), `${WS}/frontend`);
    for (const path of ['scripts/other.js', 'docs/readme.md', 'api/src/index.js']) expect(view?.visible(`${WS}/${path}`)).toBe(false);
  });

  it('a .env (or .npmrc) inside a declared path is still refused, at any depth', () => {
    const { view } = identities().admit(identity('web'), `${WS}/frontend`);
    expect(view?.visible(`${WS}/scripts/lib/.env`)).toBe(false);
    expect(view?.visible(`${WS}/scripts/lib/nested/.npmrc`)).toBe(false);
  });

  it('a declared path inside (or holding) another service\'s directory grants nothing', () => {
    for (const read of [`${WS}/api/src`, `${WS}/api`, WS]) {
      const { view } = identities([read]).admit(identity('web'), `${WS}/frontend`);
      expect(view?.visible(`${WS}/api/src/index.js`)).toBe(false);
    }
  });

  it('the declaration is the declaring directory\'s alone: another service does not get it', () => {
    const { view } = identities().admit(identity('api'), `${WS}/api`);
    expect(view?.visible(`${WS}/scripts/lib/dotnetBundleRepair.json`)).toBe(false);
  });
});

describe('declared reads in a running process', () => {
  /** A real Node process of service `web` (rooted at /frontend), its application declaring `reads` as given. */
  async function runWeb(reads: string[]): Promise<string> {
    const fs = new VirtualFileSystem();
    for (const [path, content] of Object.entries({ 'frontend/package.json': '{}', 'scripts/lib/x.json': '{"ok":true}', 'scripts/lib/.env': 'SECRET=1', 'api/package.json': '{}' })) fs.writeFile(`${WS}/${path}`, content);
    // The workspace is the project directory, as in a launch (`runtime.root`); paths reach the host absolute, as `startPreviewRuntime` hands them on.
    const processes = new ProcessHost({ fs, cwd: WS, createWorker: fakeWorker, previewOrigin: 'https://app.test', previewBase: '/__bfwc/p1/' });
    processes.declareServiceRoots('app:a', [`${WS}/frontend`, `${WS}/api`]);
    if (reads.length > 0) processes.declareServiceReads('app:a', `${WS}/frontend`, reads.map((read) => `${WS}${read}`));
    const script = `const fs = require('fs'); let x; try { x = require('../scripts/lib/x.json').ok; } catch (error) { x = error.code; } console.log(x, fs.existsSync('../scripts/lib/.env'))`;
    const proc = processes.run('node', ['-e', script], { identity: { applicationId: 'app:a', serviceId: 'web' }, cwd: `${WS}/frontend` });
    const output = await readAll(proc.combinedOutput);
    await proc.wait();
    return output;
  }

  it("regression: a process can require('../scripts/lib/x.json') once /scripts/lib is declared, and still not see the .env beside it", async () => {
    expect(await runWeb(['/scripts/lib'])).toBe('true false\n');
  });

  it('without the declaration the require fails as a missing module', async () => {
    expect(await runWeb([])).toBe('MODULE_NOT_FOUND false\n');
  });
});
