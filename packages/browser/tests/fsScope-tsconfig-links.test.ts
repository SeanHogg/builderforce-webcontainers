/** A service's view reads the packages its tsconfig `paths` point into (the Workers bundle reads them), read-only and with the same policy as a `package.json` link. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { linkedPackageDirs } from '../src/node/linkedPackages.js';
import { ProcessIdentities } from '../src/node/processIdentity.js';
import { MAX_LINKED_PACKAGES } from '../src/shared/localLinks.js';

const WS = '/home/project';
const API = `${WS}/api`;
const tsconfig = (paths: Record<string, string[]>) => JSON.stringify({ compilerOptions: { paths } });

function project(files: Record<string, string>): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  for (const [path, text] of Object.entries(files)) fs.writeFile(path, text);
  return fs;
}

const identity = (applicationId: string) => ({ identity: { applicationId, serviceId: 'api' } });

describe('linkedPackageDirs with tsconfig paths', () => {
  it('lists the owning package of each alias target, after the package.json links, each once', () => {
    const fs = project({
      [`${API}/package.json`]: JSON.stringify({ dependencies: { c: 'link:../packages/c' } }),
      [`${API}/tsconfig.json`]: tsconfig({ '@a/x': ['../packages/a/src/index.ts'], '@b/*': ['../packages/b/src/*'], '@a/y': ['../packages/a/src/y.ts'], '@own/*': ['./src/*'] }),
      [`${WS}/packages/a/package.json`]: '{}', [`${WS}/packages/b/package.json`]: '{}', [`${WS}/packages/c/package.json`]: '{}',
    });
    expect(linkedPackageDirs(fs, API, WS)).toEqual([`${WS}/packages/c`, `${WS}/packages/a`, `${WS}/packages/b`]);
  });

  it('reads JSONC, jsconfig.json, and a relative extends inside the service; follows the owner\'s package.json links but not its tsconfig', () => {
    const fs = project({
      [`${API}/jsconfig.json`]: '{ // c\n "extends": "./base.json" }',
      [`${API}/base.json`]: '{ "compilerOptions": { "paths": { "@a": ["../packages/a/index.ts",], }, }, }',
      [`${WS}/packages/a/package.json`]: JSON.stringify({ dependencies: { d: 'link:../d' } }),
      [`${WS}/packages/a/tsconfig.json`]: tsconfig({ '@e': ['../e/index.ts'] }),
      [`${WS}/packages/d/package.json`]: '{}', [`${WS}/packages/e/package.json`]: '{}',
    });
    expect(linkedPackageDirs(fs, API, WS)).toEqual([`${WS}/packages/a`, `${WS}/packages/d`]);
  });

  it('regression: a target with no owning package.json warns once; the workspace root and an escape are never owners', () => {
    const fs = project({
      [`${API}/tsconfig.json`]: tsconfig({ '@l1': ['../loose/a.ts'], '@l2': ['../loose/b.ts'], '@r': ['../index.ts'], '@up': ['../../../x/y.ts'], '@ok': ['../packages/ok/i.ts'] }),
      [`${WS}/package.json`]: '{}', [`${WS}/packages/ok/package.json`]: '{}',
    });
    const warnings: string[] = [];
    expect(linkedPackageDirs(fs, API, WS, () => true, (message) => warnings.push(message))).toEqual([`${WS}/packages/ok`]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/with no owning package\.json/);
  });

  it('regression: the cap cutting the list short is reported', () => {
    const files: Record<string, string> = {};
    const paths: Record<string, string[]> = {};
    for (let i = 0; i < MAX_LINKED_PACKAGES + 3; i++) {
      paths[`@p${i}`] = [`../packages/p${i}/index.ts`];
      files[`${WS}/packages/p${i}/package.json`] = '{}';
    }
    files[`${API}/tsconfig.json`] = tsconfig(paths);
    const warnings: string[] = [];
    expect(linkedPackageDirs(project(files), API, WS, () => true, (message) => warnings.push(message))).toHaveLength(MAX_LINKED_PACKAGES);
    expect(warnings.filter((message) => /cut short/.test(message))).toHaveLength(1);
  });

  it('regression: owner lookups share the ancestors they resolved, and run out reported', () => {
    const shared = project({
      [`${API}/tsconfig.json`]: tsconfig({ '@a': ['../packages/a/src/one/x.ts'], '@b': ['../packages/a/src/one/y.ts'] }),
      [`${WS}/packages/a/package.json`]: '{}',
    });
    const warnings: string[] = [];
    expect(linkedPackageDirs(shared, API, WS, () => true, (message) => warnings.push(message))).toEqual([`${WS}/packages/a`]);
    expect(warnings).toEqual([]);
    const files: Record<string, string> = {};
    const paths: Record<string, string[]> = {};
    // 4 x 64 = 256 lookups; each target is 5 directories below a folder with no package.json, none shared.
    for (let i = 0; i < 60; i++) paths[`@d${i}`] = [`../deep${i}/a/b/c/d/x.ts`];
    files[`${API}/tsconfig.json`] = tsconfig(paths);
    expect(linkedPackageDirs(project(files), API, WS, () => true, (message) => warnings.push(message))).toEqual([]);
    expect(warnings.some((message) => /cut short/.test(message))).toBe(true);
  });
});

describe('ProcessIdentities with tsconfig paths', () => {
  const files = {
    [`${API}/package.json`]: '{}',
    [`${API}/tsconfig.json`]: tsconfig({ '@a/x': ['../packages/a/src/index.ts'], '@web': ['../web/src/index.ts'] }),
    [`${WS}/packages/a/package.json`]: '{}',
    [`${WS}/packages/a/src/index.ts`]: 'export {}',
    [`${WS}/packages/a/.env`]: 'SECRET=1',
    [`${WS}/web/package.json`]: '{}',
    [`${WS}/web/src/index.ts`]: 'web',
  };

  it('regression: the service view reads /packages/a/src/index.ts through the tsconfig link, cannot write it, cannot read its .env', () => {
    const { view } = new ProcessIdentities(WS, {}, project(files)).admit(identity('app:a'), API);
    expect(view?.visible(`${WS}/packages/a/src/index.ts`)).toBe(true);
    expect(view?.judge({ op: 'write', path: `${WS}/packages/a/src/index.ts`, content: 'x' })).toEqual({ allow: false, reason: 'fs.outside_app' });
    expect(view?.visible(`${WS}/packages/a/.env`)).toBe(false);
    expect(view?.visible(`${WS}/packages/other/package.json`)).toBe(false);
  });

  it('regression: a tsconfig path into another service\'s directory is refused', () => {
    const identities = new ProcessIdentities(WS, {}, project(files));
    identities.declareRoots('app:b', [`${WS}/web`]);
    const { view } = identities.admit(identity('app:a'), API);
    expect(view?.visible(`${WS}/web/src/index.ts`)).toBe(false);
    expect(view?.visible(`${WS}/packages/a/src/index.ts`)).toBe(true);
  });

  it('regression: a warning about the linked list reaches onWarning with the service\'s identity, and a throwing listener changes nothing', () => {
    const fs = project({ [`${API}/tsconfig.json`]: tsconfig({ '@l': ['../loose/a.ts'] }) });
    const heard: { applicationId: string; message: string }[] = [];
    new ProcessIdentities(WS, { onWarning: (context, message) => heard.push({ applicationId: context.applicationId, message }) }, fs).admit(identity('app:a'), API);
    expect(heard).toHaveLength(1);
    expect(heard[0]?.applicationId).toBe('app:a');
    expect(() => new ProcessIdentities(WS, { onWarning: () => { throw new Error('listener'); } }, fs).admit(identity('app:a'), API)).not.toThrow();
  });
});
