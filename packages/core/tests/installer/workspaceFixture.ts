/**
 * A fixture-sized pnpm workspace: a root, `api` and `frontend`, two shared packages linked with `workspace:`, one
 * excluded directory and one directory with no package.json; a fake registry; and a lockfileVersion 9 lock with one
 * importer per project, `link:` versions for the workspace dependencies and a peer-suffixed snapshot
 * (`react-dom@18.3.1(react@18.3.1)`). The registry also has newer releases, so a test can tell a locked version
 * from the registry's latest.
 */
import { VirtualFileSystem } from '../../src/vfs.js';
import { fakeRegistry, REGISTRY, type FakeRegistry, type FixturePackage } from './fakeRegistry.js';

export const WORKSPACE_PACKAGES: Record<string, FixturePackage> = {
  leftpad: { versions: { '1.0.0': {}, '1.1.0': {} } },
  react: { versions: { '18.3.1': {}, '18.3.2': {} } },
  'react-dom': { versions: { '18.3.1': { peerDependencies: { react: '^18.3.1' } }, '18.3.2': { peerDependencies: { react: '^18.3.2' } } } },
  zod: { versions: { '3.23.8': {}, '3.24.0': {} } },
  'native-thing': { versions: { '1.0.0': { pkg: { scripts: { postinstall: 'echo built native-thing' } } } } },
};

export const WORKSPACE_YAML = `packages:
  - api
  - frontend
  - 'packages/*'
  - '!packages/ignored'
  - '!**/node_modules/**'
`;

export const MANIFESTS = {
  root: { name: 'monorepo', private: true },
  api: { name: '@acme/api', version: '0.1.0', dependencies: { '@acme/tools': 'workspace:*', zod: '^3.23.0' }, scripts: { hello: 'echo hello from api' } },
  frontend: { name: '@acme/web', version: '0.1.0', dependencies: { '@acme/ui': 'workspace:^', react: '^18.3.0', 'react-dom': '^18.3.0' } },
  tools: { name: '@acme/tools', version: '1.0.0', main: 'index.js', dependencies: { leftpad: '^1.0.0' } },
  ui: { name: '@acme/ui', version: '2.0.0', main: 'index.js', dependencies: { '@acme/tools': 'workspace:*' } },
};

async function integrityOf(registry: FakeRegistry, name: string, version: string): Promise<string> {
  const res = await registry.fetch(`${REGISTRY}/${name}`, { headers: { accept: 'application/vnd.npm.install-v1+json' } });
  const doc = JSON.parse(new TextDecoder().decode(await res.arrayBuffer())) as { versions: Record<string, { dist: { integrity: string } }> };
  return doc.versions[version]!.dist.integrity;
}

/** The lock, with the fake registry's real integrities (the request log is cleared after reading them). */
export async function workspaceLock(registry: FakeRegistry, extra: { apiSpecifierForZod?: string } = {}): Promise<string> {
  const sri = {
    leftpad: await integrityOf(registry, 'leftpad', '1.0.0'),
    react: await integrityOf(registry, 'react', '18.3.1'),
    reactDom: await integrityOf(registry, 'react-dom', '18.3.1'),
    zod: await integrityOf(registry, 'zod', '3.23.8'),
  };
  registry.requests.length = 0;
  return `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .: {}

  api:
    dependencies:
      '@acme/tools':
        specifier: workspace:*
        version: link:../packages/tools
      zod:
        specifier: ${extra.apiSpecifierForZod ?? '^3.23.0'}
        version: 3.23.8

  frontend:
    dependencies:
      '@acme/ui':
        specifier: workspace:^
        version: link:../packages/ui
      react:
        specifier: ^18.3.0
        version: 18.3.1
      react-dom:
        specifier: ^18.3.0
        version: 18.3.1(react@18.3.1)

  packages/tools:
    dependencies:
      leftpad:
        specifier: ^1.0.0
        version: 1.0.0

  packages/ui:
    dependencies:
      '@acme/tools':
        specifier: workspace:*
        version: link:../tools

packages:

  leftpad@1.0.0:
    resolution: {integrity: ${sri.leftpad}}

  react-dom@18.3.1:
    resolution: {integrity: ${sri.reactDom}}
    peerDependencies:
      react: ^18.3.1

  react@18.3.1:
    resolution: {integrity: ${sri.react}}

  zod@3.23.8:
    resolution: {integrity: ${sri.zod}}

snapshots:

  leftpad@1.0.0: {}

  react-dom@18.3.1(react@18.3.1):
    dependencies:
      react: 18.3.1

  react@18.3.1: {}

  zod@3.23.8: {}
`;
}

export interface WorkspaceFixture {
  fs: VirtualFileSystem;
  registry: FakeRegistry;
}

export interface WorkspaceFixtureOptions {
  /** Write the lock (default true). */
  lock?: boolean;
  /** pnpm-workspace.yaml's text (default {@link WORKSPACE_YAML}). */
  yaml?: string;
  /** Files written on top (workspace-relative). */
  files?: Record<string, string>;
  /** The specifier api's lock block records for zod (default the one package.json declares). */
  apiSpecifierForZod?: string;
}

/** The workspace's files (workspace-relative paths), for a file system or a kernel. */
export async function workspaceFiles(registry: FakeRegistry, options: WorkspaceFixtureOptions = {}): Promise<Record<string, string>> {
  const tree: Record<string, string> = {
    'package.json': JSON.stringify(MANIFESTS.root),
    'pnpm-workspace.yaml': options.yaml ?? WORKSPACE_YAML,
    'api/package.json': JSON.stringify(MANIFESTS.api),
    'api/src/index.js': 'export default 1;',
    'frontend/package.json': JSON.stringify(MANIFESTS.frontend),
    'packages/tools/package.json': JSON.stringify(MANIFESTS.tools),
    'packages/tools/index.js': 'module.exports = "tools source";',
    'packages/ui/package.json': JSON.stringify(MANIFESTS.ui),
    'packages/ui/index.js': 'module.exports = "ui source";',
    'packages/ignored/package.json': JSON.stringify({ name: 'ignored', dependencies: { nope: '^1.0.0' } }),
    'packages/notes/readme.md': 'no package.json here',
  };
  if (options.lock !== false) tree['pnpm-lock.yaml'] = await workspaceLock(registry, { apiSpecifierForZod: options.apiSpecifierForZod });
  return { ...tree, ...options.files };
}

/** The workspace at `/`, with its lock (unless `lock: false`) and any `files` on top. */
export async function workspaceFixture(options: WorkspaceFixtureOptions = {}): Promise<WorkspaceFixture> {
  const registry = await fakeRegistry(WORKSPACE_PACKAGES);
  const fs = new VirtualFileSystem();
  fs.writeTree(await workspaceFiles(registry, options));
  return { fs, registry };
}

/** The `version` of the package.json at `path`, or undefined. */
export const versionAt = (fs: VirtualFileSystem, path: string): string | undefined => JSON.parse(fs.readText(path) ?? 'null')?.version;
