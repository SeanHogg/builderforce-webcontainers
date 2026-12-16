/**
 * What a scoped service reads after a pnpm workspace's setup install (`pnpm install --filter "{./api}..."`): the
 * workspace's own packages are copied into the service's node_modules (the VFS has no symlinks), and the root
 * node_modules, pnpm-workspace.yaml and pnpm-lock.yaml are shared dependencies. The workspace projects its
 * `workspace:` dependencies name are readable too (a config that reads `../packages/<x>/src` directly), as a `link:`
 * target is. So the service needs no extra `reads`, and all of these stay read-only.
 */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { ProcessIdentities } from '../src/node/processIdentity.js';

const WS = '/home/project';

function apiView() {
  const fs = new VirtualFileSystem();
  for (const path of [
    'package.json',
    'pnpm-workspace.yaml',
    'pnpm-lock.yaml',
    'node_modules/.modules.yaml',
    'node_modules/typescript/package.json',
    'api/package.json',
    'api/node_modules/@acme/tools/package.json',
    'api/node_modules/@acme/tools/index.js',
    'api/node_modules/zod/package.json',
    'frontend/package.json',
    'frontend/src/page.tsx',
    'packages/tools/index.js',
  ]) fs.writeFile(`${WS}/${path}`, '{}');
  fs.writeFile(`${WS}/pnpm-workspace.yaml`, 'packages:\n  - api\n  - frontend\n  - packages/*\n');
  fs.writeFile(`${WS}/api/package.json`, JSON.stringify({ name: '@acme/api', dependencies: { '@acme/tools': 'workspace:*', zod: '^3.23.0' } }));
  fs.writeFile(`${WS}/packages/tools/package.json`, JSON.stringify({ name: '@acme/tools', version: '1.0.0' }));
  fs.writeFile(`${WS}/packages/other/package.json`, JSON.stringify({ name: '@acme/other', version: '1.0.0' }));
  fs.writeFile(`${WS}/packages/other/index.js`, '{}');
  const all = new ProcessIdentities(WS, {}, fs);
  all.declareRoots('app:a', [`${WS}/frontend`, `${WS}/api`]);
  return all.admit({ identity: { applicationId: 'app:a', serviceId: 'api' } }, `${WS}/api`).view!;
}

describe('a scoped service after a pnpm workspace install', () => {
  it('regression: reads its linked workspace package, its own node_modules, the root node_modules, the workspace file and the root lock', () => {
    const view = apiView();
    for (const path of [
      'api/node_modules/@acme/tools/index.js',
      'api/node_modules/zod/package.json',
      'node_modules/typescript/package.json',
      'pnpm-workspace.yaml',
      'pnpm-lock.yaml',
      'package.json',
    ]) expect(view.visible(`${WS}/${path}`), path).toBe(true);
  });

  it('the shared workspace files are read-only to it', () => {
    const view = apiView();
    for (const path of ['pnpm-workspace.yaml', 'pnpm-lock.yaml']) {
      expect(view.judge({ op: 'write', path: `${WS}/${path}`, content: 'x' })).toMatchObject({ allow: false });
    }
  });

  it('regression: the workspace project a workspace:* dependency names IS readable (as a link: target is), and read-only', () => {
    const view = apiView();
    expect(view.visible(`${WS}/packages/tools/index.js`)).toBe(true);
    expect(view.visible(`${WS}/packages/tools/package.json`)).toBe(true);
    expect(view.judge({ op: 'write', path: `${WS}/packages/tools/index.js`, content: 'x' })).toMatchObject({ allow: false });
  });

  it('another service, and a workspace project it does not depend on, stay hidden', () => {
    const view = apiView();
    expect(view.visible(`${WS}/frontend/src/page.tsx`)).toBe(false);
    expect(view.visible(`${WS}/packages/other/index.js`)).toBe(false);
  });
});
