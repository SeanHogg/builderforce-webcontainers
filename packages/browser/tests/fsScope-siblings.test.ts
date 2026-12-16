/** Services of ONE application are as separate as two applications: no link crosses between them; roots come and go with their application. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { FsScopes } from '../src/node/fsScope.js';
import { acceptsLinked, hiddenThroughLink } from '../src/node/linkedAccess.js';
import { linkedPackageDirs } from '../src/node/linkedPackages.js';
import { ProcessIdentities } from '../src/node/processIdentity.js';
import { MAX_LINKED_PACKAGES, PROBES_PER_ROOT } from '../src/shared/localLinks.js';

const WS = '/home/project';
const manifest = (dependencies: Record<string, string>) => JSON.stringify({ name: 'x', dependencies });
const identity = (applicationId: string, serviceId = 's') => ({ identity: { applicationId, serviceId } });

function project(files: Record<string, string>): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  for (const [path, text] of Object.entries(files)) fs.writeFile(path, text);
  return fs;
}

describe('sibling services of one application', () => {
  it('regression: /frontend linking ../api (a sibling service of the same application) grants nothing, keys included', () => {
    const fs = project({
      [`${WS}/frontend/package.json`]: manifest({ x: 'link:../api', ok: 'link:../packages/bfi-web' }),
      [`${WS}/api/package.json`]: manifest({}),
      [`${WS}/api/credentials.json`]: '{}',
      [`${WS}/api/server.pem`]: 'key',
      [`${WS}/packages/bfi-web/package.json`]: manifest({}),
    });
    const identities = new ProcessIdentities(WS, {}, fs);
    identities.declareRoots('app:a', [`${WS}/frontend`, `${WS}/api`]);
    const { view } = identities.admit(identity('app:a', 'web'), `${WS}/frontend`);
    for (const path of ['package.json', 'credentials.json', 'server.pem']) expect(view?.visible(`${WS}/api/${path}`)).toBe(false);
    expect(view?.visible(`${WS}/packages/bfi-web/package.json`)).toBe(true); // the bfi-web case still works
  });

  it('regression: a sibling that spawned first is refused too, with no declaration', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    scopes.view('app:a', `${WS}/api`);
    const web = scopes.view('app:a', `${WS}/frontend`, () => [`${WS}/api`]);
    expect(web.visible(`${WS}/api/server.pem`)).toBe(false);
  });

  it('regression: a parent directory holding a package.json and containing the sibling is refused', () => {
    const fs = project({
      [`${WS}/frontend/package.json`]: manifest({ shared: 'link:../shared' }),
      [`${WS}/shared/package.json`]: manifest({}),
      [`${WS}/shared/api/package.json`]: manifest({}),
      [`${WS}/shared/api/credentials.json`]: '{}',
    });
    const identities = new ProcessIdentities(WS, {}, fs);
    identities.declareRoots('app:a', [`${WS}/frontend`, `${WS}/shared/api`]);
    const { view } = identities.admit(identity('app:a'), `${WS}/frontend`);
    expect(view?.visible(`${WS}/shared/package.json`)).toBe(false);
    expect(view?.visible(`${WS}/shared/api/credentials.json`)).toBe(false);
  });

  it('regression: a refused target is neither counted toward the cap nor walked', () => {
    const reads: string[] = [];
    const base = project({
      [`${WS}/frontend/package.json`]: manifest({ api: 'link:../api' }),
      [`${WS}/api/package.json`]: manifest({ x: 'link:../packages/x' }),
      [`${WS}/packages/x/package.json`]: manifest({}),
    });
    const fs = { readText: (path: string) => (reads.push(path), base.readText(path)), isFile: (path: string) => base.isFile(path), isDirectory: (path: string) => base.isDirectory(path), entries: (path: string) => base.entries(path) };
    expect(linkedPackageDirs(fs, `${WS}/frontend`, WS, (dir) => dir !== `${WS}/api`)).toEqual([]);
    expect(reads).toEqual([`${WS}/frontend/package.json`]);
  });
});

describe('secret names at any level below a linked directory', () => {
  it('regression: /pkg/.env/x stays hidden, as do .dev.vars.staging and .ENV below nested folders', () => {
    const linked = [`${WS}/packages/pkg`];
    for (const path of ['.env/x', 'a/.ENV', 'a/b/.dev.vars.staging', '.npmrc']) expect(hiddenThroughLink(`${WS}/packages/pkg/${path}`, `${WS}/frontend`, linked, [])).toBe(true);
    expect(hiddenThroughLink(`${WS}/packages/pkg/src/index.js`, `${WS}/frontend`, linked, [])).toBe(false);
    expect(hiddenThroughLink(`${WS}/frontend/.env`, `${WS}/frontend`, linked, [])).toBe(false);
  });
});

describe('forgetting an application\'s directories', () => {
  const link = (dir: string) => () => [dir];

  it('regression: after dispose and a re-declare under a new id, the old id\'s roots are no longer foreign', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    scopes.declare('app:old', [`${WS}/frontend`, `${WS}/api`]);
    expect(scopes.view('app:probe', `${WS}/web`, link(`${WS}/api`)).visible(`${WS}/api/package.json`)).toBe(false);
    scopes.forget('app:old');
    scopes.declare('app:new', [`${WS}/frontend`, `${WS}/api`]);
    // The same directories are the successor's now: the successor's frontend still cannot read its own api...
    expect(scopes.view('app:new', `${WS}/frontend`, link(`${WS}/api`)).visible(`${WS}/api/package.json`)).toBe(false);
    // ...and a directory only the old id had is no one's.
    scopes.declare('app:old2', [`${WS}/gone`]);
    scopes.forget('app:old2');
    expect(scopes.view('app:new', `${WS}/other`, link(`${WS}/gone`)).visible(`${WS}/gone/package.json`)).toBe(true);
  });

  it('regression: a stop or restart (release) keeps the roots, forget alone removes them', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    scopes.declare('app:b', [`${WS}/api`]);
    scopes.view('app:b', `${WS}/api`);
    scopes.release('app:b');
    expect(scopes.view('app:a', `${WS}/frontend`, link(`${WS}/api`)).visible(`${WS}/api/package.json`)).toBe(false);
    scopes.forget('app:b');
    expect(scopes.view('app:c', `${WS}/web`, link(`${WS}/api`)).visible(`${WS}/api/package.json`)).toBe(true);
  });
});

describe('a service without a root (declared as the workspace)', () => {
  it('regression: frontend (root /frontend) plus a root-less service still gives /frontend access to /packages/bfi-web', () => {
    const fs = project({
      [`${WS}/frontend/package.json`]: manifest({ '@seanhogg/bfi-web': 'link:../packages/bfi-web' }),
      [`${WS}/packages/bfi-web/package.json`]: manifest({}),
    });
    const identities = new ProcessIdentities(WS, {}, fs);
    identities.declareRoots('app:a', [`${WS}/frontend`, WS]); // `service.root ?? '/'` maps to the workspace
    const { view } = identities.admit(identity('app:a', 'web'), `${WS}/frontend`);
    expect(view?.visible(`${WS}/packages/bfi-web/package.json`)).toBe(true);
  });

  it('a view rooted at the workspace itself still sees the project and cannot write into a sibling service\'s directory', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    scopes.declare('app:a', [`${WS}/frontend`, WS]);
    const root = scopes.view('app:a', WS);
    expect(root.visible(`${WS}/packages/bfi-web/package.json`)).toBe(true);
    expect(root.judge({ op: 'write', path: `${WS}/frontend/a.js`, content: 'x' })).toEqual({ allow: false, reason: 'fs.outside_app' });
  });
});

describe('declaring with an owner', () => {
  const link = (dir: string) => () => [dir];

  it('regression: two owners of one application id each keep their roots; forget drops them only when none holds them', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    const [one, two] = [{}, {}];
    scopes.declare('app:u', [`${WS}/api`], one);
    scopes.declare('app:u', [`${WS}/api`], two);
    scopes.forget('app:u', one);
    expect(scopes.view('app:x', `${WS}/web`, link(`${WS}/api`)).visible(`${WS}/api/package.json`)).toBe(false);
    scopes.forget('app:u', two);
    expect(scopes.view('app:y', `${WS}/web2`, link(`${WS}/api`)).visible(`${WS}/api/package.json`)).toBe(true);
  });

  it('regression: declaring again REPLACES the owner\'s set (a removed service stops counting), and a new directory rebuilds the views it narrows', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    const owner = {};
    scopes.declare('app:n', [`${WS}/a`, `${WS}/b`], owner);
    const probe = scopes.view('app:p', `${WS}/web`, link(`${WS}/b`));
    expect(probe.visible(`${WS}/b/package.json`)).toBe(false);
    scopes.declare('app:n', [`${WS}/a`], owner);
    expect(scopes.view('app:q', `${WS}/web2`, link(`${WS}/b`)).visible(`${WS}/b/package.json`)).toBe(true);
    const before = (probe as { revision: number }).revision;
    scopes.declare('app:n', [`${WS}/a`, `${WS}/c`], owner);
    expect((probe as { revision: number }).revision).toBe(before); // c is not under probe's root or links
    const linking = scopes.view('app:r', `${WS}/web3`, link(`${WS}/pk`)) as { revision: number };
    scopes.declare('app:n', [`${WS}/pk/sub`], owner);
    expect(linking.revision).toBe(1);
  });
});

describe('page-side probe budget', () => {
  it('regression: candidates that are not packages use the shared probe budget, so a real one after it is never probed', () => {
    const deps: Record<string, string> = {};
    for (let i = 0; i < PROBES_PER_ROOT * MAX_LINKED_PACKAGES + 5; i++) deps[`m${i}`] = `link:../missing/m${i}`;
    deps.zreal = 'link:../packages/real';
    const fs = project({ [`${WS}/frontend/package.json`]: manifest(deps), [`${WS}/packages/real/package.json`]: '{}' });
    expect(linkedPackageDirs(fs, `${WS}/frontend`, WS)).toEqual([]);
    expect(linkedPackageDirs(project({ [`${WS}/frontend/package.json`]: manifest({ zreal: 'link:../packages/real' }), [`${WS}/packages/real/package.json`]: '{}' }), `${WS}/frontend`, WS)).toEqual([`${WS}/packages/real`]);
  });
});

describe('memo keys and secret names', () => {
  it('regression: an application id of "" does not make the nested-foreign and nested-all lists collide', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    scopes.declare('', [`${WS}/apps/api`]);
    const view = scopes.view('', `${WS}/apps`);
    expect(view.visible(`${WS}/apps/api/x.js`)).toBe(true); // its own application's sibling: not another application's
    expect(view.judge({ op: 'write', path: `${WS}/apps/api/x.js`, content: 'x' })).toEqual({ allow: false, reason: 'fs.outside_app' }); // but never written
  });

  it('regression: a linked directory itself named like a secret (.env.d) is refused and hidden', () => {
    const policy = { workspace: WS, root: `${WS}/frontend`, foreignRoots: [] };
    expect(acceptsLinked(policy, `${WS}/packages/.env.d`)).toBe(false);
    expect(acceptsLinked(policy, `${WS}/packages/.env.d/inner`)).toBe(false);
    expect(acceptsLinked(policy, `${WS}/packages/ok`)).toBe(true);
    expect(hiddenThroughLink(`${WS}/packages/.env.d/index.js`, `${WS}/frontend`, [`${WS}/packages/.env.d`], [])).toBe(true);
    const view = new FsScopes({ workspaceRoot: WS }).view('app:a', `${WS}/frontend`, () => [`${WS}/packages/.env.d`]);
    expect(view.visible(`${WS}/packages/.env.d/index.js`)).toBe(false);
  });

  it('regression: the workspace .npmrc is hidden by the one secret-name predicate, in any letter case', () => {
    const view = new FsScopes({ workspaceRoot: WS }).view('app:a', WS);
    for (const name of ['.npmrc', '.NPMRC']) expect(view.visible(`${WS}/${name}`)).toBe(false);
    expect(view.visible(`${WS}/.env`)).toBe(true); // a root-level service reads its own .env
  });
});

describe('a workspace-rooted service of ANOTHER application', () => {
  it('regression: app X at /ws/x cannot link a package dir of the root-level service of app Y (/ws/server)', () => {
    const fs = project({
      [`${WS}/x/package.json`]: manifest({ server: 'link:../server', bfi: 'link:../packages/bfi-web' }),
      [`${WS}/server/package.json`]: manifest({}),
      [`${WS}/server/data.json`]: '{}',
      [`${WS}/packages/bfi-web/package.json`]: manifest({}),
    });
    const identities = new ProcessIdentities(WS, {}, fs);
    identities.declareRoots('app:y', [WS]); // Y has a service without a root
    identities.declareRoots('app:x', [`${WS}/x`]);
    const { view } = identities.admit(identity('app:x'), `${WS}/x`);
    expect(view?.visible(`${WS}/server/data.json`)).toBe(false);
    expect(view?.visible(`${WS}/server/package.json`)).toBe(false);
    expect(view?.visible(`${WS}/packages/bfi-web/package.json`)).toBe(false); // every link into Y's project is refused
  });

  it('regression: the root-less service of the same application stays excluded, so frontend still reaches packages/bfi-web', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    scopes.declare('app:a', [`${WS}/frontend`, WS]);
    const view = scopes.view('app:a', `${WS}/frontend`, (accepts) => [`${WS}/packages/bfi-web`].filter(accepts));
    expect(view.visible(`${WS}/packages/bfi-web/package.json`)).toBe(true);
  });
});

describe('keys cannot collide', () => {
  it('regression: application ids and roots containing newlines do not alias the view or lists of another application', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    const first = scopes.view('a'+String.fromCharCode(10)+'/home/project/x', `${WS}/y`);
    const second = scopes.view('a', `${WS}/x`+String.fromCharCode(10)+`${WS}/y`);
    expect(second).not.toBe(first);
    expect(second.applicationId).toBe('a');
  });
});
