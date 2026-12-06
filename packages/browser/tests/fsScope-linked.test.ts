/** A service's view reads the local packages its manifest links (`link:` / `file:`), read-only, and nothing a link could smuggle in. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { FsScopes } from '../src/node/fsScope.js';
import { linkedPackageDirs } from '../src/node/linkedPackages.js';
import { MAX_LINKED_PACKAGES } from '../src/shared/localLinks.js';
import { ProcessIdentities } from '../src/node/processIdentity.js';

const WS = '/home/project';
const manifest = (dependencies: Record<string, string>) => JSON.stringify({ name: 'x', dependencies });

function project(files: Record<string, string>): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  for (const [path, text] of Object.entries(files)) fs.writeFile(path, text);
  return fs;
}

const identity = (applicationId: string) => ({ identity: { applicationId, serviceId: 's' } });

describe('linkedPackageDirs', () => {
  it('lists linked package directories, transitively and once each', () => {
    const fs = project({
      [`${WS}/frontend/package.json`]: manifest({ a: 'link:../packages/a', b: 'file:../packages/b', react: '^19.0.0' }),
      [`${WS}/packages/a/package.json`]: manifest({ b: 'link:../b', up: 'link:../../frontend' }),
      [`${WS}/packages/b/package.json`]: manifest({}),
    });
    expect(linkedPackageDirs(fs, `${WS}/frontend`, WS)).toEqual([`${WS}/packages/a`, `${WS}/packages/b`]);
  });

  it('regression: file:../.env and a link to a single file are refused (only a package DIRECTORY counts)', () => {
    const fs = project({
      [`${WS}/frontend/package.json`]: manifest({ env: 'file:../.env', vars: 'link:../api/.dev.vars', ok: 'link:../packages/ok' }),
      [`${WS}/.env`]: 'SECRET=1',
      [`${WS}/api/.dev.vars`]: 'JWT=1',
      [`${WS}/packages/ok/package.json`]: manifest({}),
    });
    expect(linkedPackageDirs(fs, `${WS}/frontend`, WS)).toEqual([`${WS}/packages/ok`]);
  });

  it('regression: a directory without a package.json is refused', () => {
    const fs = project({ [`${WS}/frontend/package.json`]: manifest({ x: 'link:../notes' }), [`${WS}/notes/readme.md`]: 'hi' });
    expect(linkedPackageDirs(fs, `${WS}/frontend`, WS)).toEqual([]);
  });

  it('ignores escapes, the workspace itself, tarballs, workspace: specs and a manifest that is not JSON', () => {
    const fs = project({
      [`${WS}/frontend/package.json`]: manifest({ out: 'link:../../outside', abs: 'link:/etc', tgz: 'file:../x.tgz', self: 'link:..', ws: 'workspace:*', ok: 'link:../packages/ok' }),
      [`${WS}/packages/ok/package.json`]: '{ not json',
    });
    expect(linkedPackageDirs(fs, `${WS}/frontend`, WS)).toEqual([`${WS}/packages/ok`]);
    expect(linkedPackageDirs(project({}), `${WS}/frontend`, WS)).toEqual([]);
  });

  it('regression: a manifest over the size cap is ignored', () => {
    const fs = project({ [`${WS}/frontend/package.json`]: JSON.stringify({ pad: 'x'.repeat(1024 * 1024), dependencies: { a: 'link:../a' } }), [`${WS}/a/package.json`]: '{}' });
    expect(linkedPackageDirs(fs, `${WS}/frontend`, WS)).toEqual([]);
  });

  it('regression: a workspace rooted at / grants nothing', () => {
    const fs = project({ '/frontend/package.json': manifest({ a: 'link:../a' }), '/a/package.json': '{}' });
    expect(linkedPackageDirs(fs, '/frontend', '/')).toEqual([]);
  });

  it('caps how many it adds', () => {
    const files: Record<string, string> = {};
    const deps: Record<string, string> = {};
    for (let i = 0; i < MAX_LINKED_PACKAGES + 10; i++) {
      deps[`p${i}`] = `link:../packages/p${i}`;
      files[`${WS}/packages/p${i}/package.json`] = '{}';
    }
    files[`${WS}/frontend/package.json`] = manifest(deps);
    expect(linkedPackageDirs(project(files), `${WS}/frontend`, WS)).toHaveLength(MAX_LINKED_PACKAGES);
  });
});

describe('FsScopes linked packages', () => {
  it('reads a linked package but never writes it; unrelated siblings stay hidden', () => {
    const view = new FsScopes({ workspaceRoot: WS }).view('app:a', `${WS}/frontend`, () => [`${WS}/packages/bfi-web`]);
    expect(view.visible(`${WS}/packages/bfi-web/package.json`)).toBe(true);
    expect(view.visible(`${WS}/packages/other/package.json`)).toBe(false);
    expect(view.judge({ op: 'write', path: `${WS}/packages/bfi-web/package.json`, content: 'x' })).toEqual({ allow: false, reason: 'fs.outside_app' });
  });

  it('hides secret basenames beneath a linked directory, not the service\'s own', () => {
    const view = new FsScopes({ workspaceRoot: WS }).view('app:a', `${WS}/frontend`, () => [`${WS}/packages/x`]);
    for (const name of ['.env', '.env.local', '.dev.vars', '.npmrc']) expect(view.visible(`${WS}/packages/x/${name}`)).toBe(false);
    expect(view.visible(`${WS}/packages/x/index.js`)).toBe(true);
    expect(view.visible(`${WS}/frontend/.env`)).toBe(true);
  });

  it('refuses a linked directory that holds the service directory (link:.. from /apps/web)', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    const view = scopes.view('app:a', `${WS}/apps/web`, () => [`${WS}/apps`, `${WS}/apps/web/..`, WS]);
    expect(view.visible(`${WS}/apps/api/package.json`)).toBe(false);
    expect(view.visible(`${WS}/apps/web/package.json`)).toBe(true);
  });

  it('regression: a link to another application\'s directory grants nothing, secrets included', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    scopes.view('app:b', `${WS}/api`);
    const view = scopes.view('app:a', `${WS}/frontend`, () => [`${WS}/api`, `${WS}/api/sub`, WS]);
    expect(view.visible(`${WS}/api/package.json`)).toBe(false);
    expect(view.visible(`${WS}/api/.dev.vars`)).toBe(false);
    expect(view.visible(`${WS}/api/sub/x.js`)).toBe(false);
  });

  it('a foreign root that becomes known later is cut out of a linked directory, and the view is rebuilt', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    const view = scopes.view('app:a', `${WS}/frontend`, () => [`${WS}/packages`]) as { revision: number; visible(path: string): boolean };
    expect(view.visible(`${WS}/packages/api/package.json`)).toBe(true);
    scopes.view('app:b', `${WS}/packages/api`);
    expect(view.visible(`${WS}/packages/api/package.json`)).toBe(false);
    expect(view.revision).toBe(1);
  });

  it('grants nothing in a workspace rooted at /', () => {
    const view = new FsScopes({ workspaceRoot: '/' }).view('app:a', '/frontend', () => ['/packages/x']);
    expect(view.visible('/packages/x/package.json')).toBe(false);
  });

  it('regression: the linked set is asked for once, at creation, and again only after release', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    let asked = 0;
    let links = [`${WS}/packages/a`];
    const ask = () => (asked++, links);
    const first = scopes.view('app:a', `${WS}/frontend`, ask);
    scopes.view('app:a', `${WS}/frontend`, ask);
    expect(asked).toBe(1);
    links = [`${WS}/packages/a`, `${WS}/packages/b`];
    expect(scopes.view('app:a', `${WS}/frontend`, ask).visible(`${WS}/packages/b/x`)).toBe(false); // frozen while running
    scopes.release('app:a');
    const restarted = scopes.view('app:a', `${WS}/frontend`, ask);
    expect(restarted).not.toBe(first);
    expect(restarted.visible(`${WS}/packages/b/x`)).toBe(true);
    expect(asked).toBe(2);
  });
});

describe('ProcessIdentities', () => {
  it('regression: an install in /frontend sees ../packages/bfi-web/package.json (no package.json at /home/project/packages/bfi-web)', () => {
    const fs = project({
      [`${WS}/frontend/package.json`]: manifest({ '@seanhogg/bfi-web': 'link:../packages/bfi-web' }),
      [`${WS}/packages/bfi-web/package.json`]: manifest({}),
    });
    const { view } = new ProcessIdentities(WS, {}, fs).admit(identity('app:a'), `${WS}/frontend`);
    expect(view?.visible(`${WS}/packages/bfi-web/package.json`)).toBe(true);
    expect(view?.visible(`${WS}/api/package.json`)).toBe(false);
  });

  it('a link added after the first admit takes effect only after releaseViews', () => {
    const fs = project({ [`${WS}/frontend/package.json`]: manifest({}), [`${WS}/packages/late/package.json`]: '{}' });
    const identities = new ProcessIdentities(WS, {}, fs);
    expect(identities.admit(identity('app:a'), `${WS}/frontend`).view?.visible(`${WS}/packages/late/package.json`)).toBe(false);
    fs.writeFile(`${WS}/frontend/package.json`, manifest({ late: 'link:../packages/late' }));
    expect(identities.admit(identity('app:a'), `${WS}/frontend`).view?.visible(`${WS}/packages/late/package.json`)).toBe(false);
    identities.releaseViews('app:a');
    expect(identities.admit(identity('app:a'), `${WS}/frontend`).view?.visible(`${WS}/packages/late/package.json`)).toBe(true);
  });
});

describe('FsScopes known service directories', () => {
  const nestedWrite = { op: 'write', path: `${WS}/apps/api/server.js`, content: 'x' } as const;

  it('regression: releasing B while A stays live does not let A read or write the directory of B nested inside its own', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    scopes.view('app:b', `${WS}/apps/api`);
    const a = scopes.view('app:a', `${WS}/apps`);
    expect(a.visible(`${WS}/apps/api/.dev.vars`)).toBe(false);
    scopes.release('app:b');
    expect(a.visible(`${WS}/apps/api/.dev.vars`)).toBe(false);
    expect(a.judge(nestedWrite)).toEqual({ allow: false, reason: 'fs.outside_app' });
    expect(scopes.view('app:a', `${WS}/apps`).visible(`${WS}/apps/api/.dev.vars`)).toBe(false);
  });

  it('regression: releasing B does not let A read the directory of B through a link either', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    scopes.view('app:b', `${WS}/packages/api`);
    const a = scopes.view('app:a', `${WS}/frontend`, () => [`${WS}/packages`]);
    scopes.release('app:b');
    expect(a.visible(`${WS}/packages/api/package.json`)).toBe(false);
    expect(scopes.view('app:a', `${WS}/other`, () => [`${WS}/packages/api`]).visible(`${WS}/packages/api/package.json`)).toBe(false);
  });

  it('regression: a link to a service directory that has not spawned yet grants nothing once the spec declared it', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    scopes.declare('app:b', [`${WS}/api`]);
    const a = scopes.view('app:a', `${WS}/frontend`, () => [`${WS}/api`, `${WS}/packages/ok`]);
    expect(a.visible(`${WS}/api/package.json`)).toBe(false);
    expect(a.visible(`${WS}/packages/ok/package.json`)).toBe(true);
  });

  it('a newly known root that CONTAINS a linked directory rebuilds the linking view', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    const a = scopes.view('app:a', `${WS}/frontend`, () => [`${WS}/packages/x`]);
    scopes.declare('app:b', [`${WS}/packages`]);
    expect(a.revision).toBe(1);
    expect(a.visible(`${WS}/packages/x/package.json`)).toBe(false);
  });

  it('refuses remove and mkdir inside a linked directory, and keeps /api and /api2 apart', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    scopes.declare('app:b', [`${WS}/api`]);
    const a = scopes.view('app:a', `${WS}/frontend`, () => [`${WS}/api2`, `${WS}/packages/x`]);
    expect(a.visible(`${WS}/api2/package.json`)).toBe(true);
    expect(a.visible(`${WS}/api/package.json`)).toBe(false);
    for (const op of ['remove', 'mkdir'] as const) expect(a.judge({ op, path: `${WS}/packages/x/dir` })).toEqual({ allow: false, reason: 'fs.outside_app' });
  });

  it('declared roots reach the scopes through ProcessIdentities', () => {
    const fs = project({ [`${WS}/frontend/package.json`]: manifest({ api: 'link:../api' }), [`${WS}/api/package.json`]: '{}' });
    const identities = new ProcessIdentities(WS, {}, fs);
    identities.declareRoots('app:b', [`${WS}/api`]);
    expect(identities.admit(identity('app:a'), `${WS}/frontend`).view?.visible(`${WS}/api/package.json`)).toBe(false);
  });
});
