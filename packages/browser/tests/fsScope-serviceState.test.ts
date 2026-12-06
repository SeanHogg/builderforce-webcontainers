/**
 * `/.bfwc` is read-only to application processes. The one exception is a state directory the platform granted to ONE service
 * (a Worker's KV, R2 and Durable Object data under `/.bfwc/workers/<service>/`): that service's own processes read and write
 * it; no other process writes it or sees it.
 */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { FsScopes } from '../src/node/fsScope.js';
import { ProcessIdentities } from '../src/node/processIdentity.js';

const WS = '/home/project';
const STATE = `${WS}/.bfwc/workers/api`;
const write = (path: string) => ({ op: 'write' as const, path, content: 'x' });
const identity = (serviceId: string, applicationId = 'app:a') => ({ identity: { applicationId, serviceId } });

function identities(): ProcessIdentities {
  const all = new ProcessIdentities(WS, {}, new VirtualFileSystem());
  all.declareRoots('app:a', [`${WS}/api`, `${WS}/frontend`]);
  all.grantState({ applicationId: 'app:a', serviceId: 'api' }, STATE);
  return all;
}

describe('a service\'s state directory', () => {
  it('regression: the Worker\'s own process writes its KV, R2 and Durable Object state under its own directory', () => {
    const { view } = identities().admit(identity('api'), `${WS}/api`);
    for (const path of [`${STATE}/kv/KV/key`, `${STATE}/r2/BUCKET/object`, `${STATE}/do/COUNTER/id.json`]) {
      expect(view?.judge(write(path))).toEqual({ allow: true });
      expect(view?.visible(path)).toBe(true);
    }
    expect(view?.judge({ op: 'mkdir', path: `${STATE}/kv` })).toEqual({ allow: true });
    expect(view?.judge({ op: 'remove', path: `${STATE}/kv/KV/key` })).toEqual({ allow: true });
    expect(view?.visible(`${WS}/.bfwc/workers`)).toBe(true);
  });

  it('regression: the rest of `.bfwc` stays read-only to that process, the state directory itself and another service\'s included', () => {
    const { view } = identities().admit(identity('api'), `${WS}/api`);
    for (const path of [`${WS}/.bfwc/workers/unparseable-modules.json`, `${WS}/.bfwc/workers/other/kv/key`, `${WS}/.bfwc/shims/entry.js`, '/.bfwc/x']) {
      expect(view?.judge(write(path))).toMatchObject({ allow: false, reason: 'fs.protected_path' });
    }
    expect(view?.judge({ op: 'remove', path: STATE })).toMatchObject({ allow: false, reason: 'fs.protected_path' });
  });

  it('regression: another service of the application sharing the directory, a sibling service and another application are refused (`fs.protected_path`) and do not see it', () => {
    const all = identities();
    const others = [all.admit(identity('migrate'), `${WS}/api`), all.admit(identity('web'), `${WS}/frontend`), all.admit(identity('api', 'app:b'), `${WS}/other`)];
    for (const { view } of others) {
      expect(view?.judge(write(`${STATE}/kv/KV/key`))).toMatchObject({ allow: false, reason: 'fs.protected_path' });
      expect(view?.visible(`${STATE}/kv/KV/key`)).toBe(false);
    }
  });

  it('a view made before the grant is rebuilt, so it stops showing the directory', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    const early = scopes.view('app:a', `${WS}/api`);
    expect(early.visible(`${STATE}/kv/KV/key`)).toBe(true);
    const before = early.revision;
    scopes.grantState('app:a', 'api', STATE);
    expect(early.revision).toBeGreaterThan(before);
    expect(early.visible(`${STATE}/kv/KV/key`)).toBe(false);
    expect(scopes.forService(early, 'api').visible(`${STATE}/kv/KV/key`)).toBe(true);
    expect(scopes.forService(early, 'migrate')).toBe(early);
  });

  it('only a directory inside a platform path can be granted', () => {
    const scopes = new FsScopes({ workspaceRoot: WS });
    expect(() => scopes.grantState('app:a', 'api', `${WS}/frontend`)).toThrow('is not inside a platform path');
    expect(() => scopes.grantState('app:a', 'api', `${WS}/.bfwc`)).toThrow('is not inside a platform path');
  });
});
