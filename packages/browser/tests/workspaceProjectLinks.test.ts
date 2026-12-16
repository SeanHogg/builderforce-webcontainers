/** `workspace:` dependencies resolved to the pnpm workspace projects they name, for a service's view. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '@seanhogg/builderforce-webcontainers-core';
import { workspaceLinkResolver } from '../src/shared/workspaceProjectLinks.js';
import { linkedPackageDirs } from '../src/node/linkedPackages.js';

const WS = '/home/project';

function workspace(yaml = 'packages:\n  - frontend\n  - packages/*\n'): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  fs.writeFile(`${WS}/pnpm-workspace.yaml`, yaml);
  fs.writeFile(`${WS}/package.json`, JSON.stringify({ name: 'root' }));
  fs.writeFile(`${WS}/frontend/package.json`, JSON.stringify({ name: 'web', dependencies: { '@acme/ui': 'workspace:^', alias: 'workspace:@acme/brain@*', react: '^19' } }));
  fs.writeFile(`${WS}/packages/ui/package.json`, JSON.stringify({ name: '@acme/ui', version: '1.0.0', dependencies: { '@acme/tools': 'workspace:*' } }));
  fs.writeFile(`${WS}/packages/tools/package.json`, JSON.stringify({ name: '@acme/tools', version: '1.0.0' }));
  fs.writeFile(`${WS}/packages/brain/package.json`, JSON.stringify({ name: '@acme/brain', version: '1.0.0' }));
  return fs;
}

describe('workspaceLinkResolver', () => {
  it('resolves workspace: specs (and aliases) to the projects they name', () => {
    expect(workspaceLinkResolver(workspace())(`${WS}/frontend`).sort()).toEqual([`${WS}/packages/brain`, `${WS}/packages/ui`]);
  });

  it('is empty outside a pnpm workspace, and for a directory that is no project of it', () => {
    const fs = workspace();
    fs.rm(`${WS}/pnpm-workspace.yaml`);
    expect(workspaceLinkResolver(fs)(`${WS}/frontend`)).toEqual([]);
    expect(workspaceLinkResolver(workspace())(`${WS}/docs`)).toEqual([]);
  });

  it('reports a workspace file it cannot read, and grants nothing', () => {
    const warnings: string[] = [];
    expect(workspaceLinkResolver(workspace('packages: [unclosed'), (m) => warnings.push(m))(`${WS}/frontend`)).toEqual([]);
    expect(warnings[0]).toMatch(/pnpm-workspace\.yaml: its projects could not be read/);
  });
});

describe('linkedPackageDirs with workspace: dependencies', () => {
  it('regression: a service links the workspace projects it names, transitively', () => {
    expect(linkedPackageDirs(workspace(), `${WS}/frontend`, WS).sort()).toEqual([`${WS}/packages/brain`, `${WS}/packages/tools`, `${WS}/packages/ui`]);
  });
});
