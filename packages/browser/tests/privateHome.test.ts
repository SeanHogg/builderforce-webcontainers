/**
 * Each application service has a private HOME and TMPDIR under `/.bfwc/home/<app>/<service>`: its own processes read and write
 * it, and every other process is refused (`fs.protected_path`) and cannot see it.
 */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem, type SecurityContext, type ShieldDecision } from '@seanhogg/builderforce-webcontainers-core';
import { ProcessHost } from '../src/node/processHost.js';
import { PRIVATE_HOMES, privateHomeEnv, privateHomeOf } from '../src/node/privateHome.js';
import { fakeWorker, readAll } from './helpers.js';

const WS = '/home/project';
const WEB = { applicationId: 'app:a', serviceId: 'web' };
const API = { applicationId: 'app:a', serviceId: 'api' };
const WEB_HOME = `${PRIVATE_HOMES}/app%3Aa/web`;

describe('privateHomeOf / privateHomeEnv', () => {
  it('one directory per (application, service), under the platform path', () => {
    expect(privateHomeOf(WEB)).toBe(WEB_HOME);
    expect(privateHomeOf({ applicationId: 'p1', serviceId: 'api' })).toBe(`${PRIVATE_HOMES}/p1/api`);
  });

  it('encodes ids so none climbs out or names another directory', () => {
    expect(privateHomeOf({ applicationId: '..', serviceId: 'a/b' })).toBe(`${PRIVATE_HOMES}/%2E%2E/a%2Fb`);
  });

  it('points HOME at the home and TMPDIR, TMP and TEMP at its tmp', () => {
    expect(privateHomeEnv('/h')).toEqual({ HOME: '/h', TMPDIR: '/h/tmp', TMP: '/h/tmp', TEMP: '/h/tmp' });
  });
});

function host() {
  const fs = new VirtualFileSystem();
  for (const path of ['frontend/package.json', 'api/package.json']) fs.writeFile(`${WS}/${path}`, '{}');
  const decisions: Array<[SecurityContext, ShieldDecision]> = [];
  const processes = new ProcessHost({ fs, cwd: WS, createWorker: fakeWorker, previewOrigin: 'https://app.test', previewBase: '/__bfwc/p1/', security: { onDecision: (context, decision) => decisions.push([context, decision]) } });
  processes.declareServiceRoots('app:a', [`${WS}/frontend`, `${WS}/api`]);
  const run = async (identity: SecurityContext, root: string, script: string) => {
    const proc = processes.run('node', ['-e', script], { identity, cwd: `${WS}/${root}` });
    const output = await readAll(proc.combinedOutput);
    await proc.wait();
    return output;
  };
  return { fs, decisions, run };
}

describe('a service\'s private HOME and TMPDIR', () => {
  it('HOME, TMPDIR, TMP, TEMP, os.homedir() and os.tmpdir() are the service\'s own', async () => {
    const { run } = host();
    const output = await run(WEB, 'frontend', `const os = require('os'); console.log([process.env.HOME, process.env.TMPDIR, process.env.TMP, process.env.TEMP, os.homedir(), os.tmpdir()].join(' '))`);
    expect(output).toBe(`${WEB_HOME} ${WEB_HOME}/tmp ${WEB_HOME}/tmp ${WEB_HOME}/tmp ${WEB_HOME} ${WEB_HOME}/tmp\n`);
  });

  it('the owning service writes and reads in HOME and tmp, and the writes stay', async () => {
    const { fs, run } = host();
    const script = `const fs = require('fs'), os = require('os'), path = require('path');
      fs.writeFileSync(path.join(os.tmpdir(), 't.txt'), 'tmp'); fs.writeFileSync(path.join(os.homedir(), '.rc'), 'home');
      setTimeout(() => console.log(fs.readFileSync(path.join(os.tmpdir(), 't.txt'), 'utf8'), fs.readFileSync(path.join(os.homedir(), '.rc'), 'utf8')), 300);`;
    expect(await run(WEB, 'frontend', script)).toBe('tmp home\n');
    expect(fs.readText(`${WEB_HOME}/tmp/t.txt`)).toBe('tmp');
    expect(fs.readText(`${WEB_HOME}/.rc`)).toBe('home');
  });

  it('regression: mkdir under ~/.cache, then a later write into it, succeeds (what Next.js does before downloading swc)', async () => {
    const { fs, run } = host();
    const script = `const fs = require('fs'), os = require('os'), path = require('path'); const dir = path.join(os.homedir(), '.cache', 'next-swc');
      fs.mkdirSync(dir, { recursive: true });
      setTimeout(() => { fs.writeFileSync(path.join(dir, 'swc.tgz.temp'), 'x'); console.log(fs.existsSync(dir), fs.readFileSync(path.join(dir, 'swc.tgz.temp'), 'utf8')); }, 300);`;
    expect(await run(WEB, 'frontend', script)).toBe('true x\n');
    expect(fs.readText(`${WEB_HOME}/.cache/next-swc/swc.tgz.temp`)).toBe('x');
  });

  it('a sibling service cannot see the home, and its write there is refused fs.protected_path', async () => {
    const { fs, decisions, run } = host();
    await run(WEB, 'frontend', `require('fs').writeFileSync(require('os').homedir() + '/secret', 'web')`);
    const script = `const fs = require('fs'); console.log(fs.existsSync(${JSON.stringify(WEB_HOME)}), fs.existsSync(${JSON.stringify(`${WEB_HOME}/secret`)}));
      try { fs.mkdirSync(${JSON.stringify(`${WEB_HOME}/x`)}, { recursive: true }); fs.writeFileSync(${JSON.stringify(`${WEB_HOME}/x/f`)}, 'api'); } catch (error) { console.log(error.code); }
      setTimeout(() => console.log(fs.existsSync(${JSON.stringify(`${WEB_HOME}/x/f`)})), 300);`;
    const output = await run(API, 'api', script);
    expect(output.split('\n')[0]).toBe('false false');
    expect(output.trim().split('\n').at(-1)).toBe('false');
    expect(fs.readText(`${WEB_HOME}/secret`)).toBe('web');
    expect(fs.exists(`${WEB_HOME}/x/f`)).toBe(false);
    expect(decisions.filter(([context, decision]) => context.serviceId === 'api' && !decision.allow).map(([, decision]) => !decision.allow && decision.reason)).toContain('fs.protected_path');
  });

  it('its own HOME is the sibling\'s own too: each service gets a different one', async () => {
    const { run } = host();
    expect(await run(API, 'api', `console.log(require('os').homedir())`)).toBe(`${PRIVATE_HOMES}/app%3Aa/api\n`);
  });
});
