/** A request-scoped, asynchronous workspace reader. All paths are relative to the real project root. */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  dirname, join as workspacePath, parsePnpmWorkspace, PNPM_WORKSPACE_FILE, workspaceDependencyIndex,
  workspaceManifest, workspaceTraversal, type WorkspaceProject,
} from '@seanhogg/builderforce-webcontainers-core';
import { containedFile, readContained } from '../../shared/containedFile.js';
import { MAX_MANIFEST_BYTES } from '../../shared/localLinks.js';
import { mapLimit } from '../../shared/mapLimit.js';
import { isUnlinkedDirectory, READ_CONCURRENCY } from './projectPaths.js';

export function projectWorkspaceReader(root: string) {
  function onDisk(path: string) {
    if (path.includes('\\') || path.split('/').includes('..')) return undefined;
    return path === '/' ? root : join(root, path);
  }

  async function file(path: string) {
    const absolute = onDisk(path);
    if (!absolute) return undefined;
    const found = await containedFile(root, absolute);
    return found && typeof found === 'object' && found.real === absolute ? found : undefined;
  }

  return {
    isFile: async (path: string) => !!(await file(path)),
    async readText(path: string) {
      const found = await file(path);
      if (!found) return undefined;
      if (found.size > MAX_MANIFEST_BYTES) throw new Error(`${path.replace(/^\//, '')} is larger than ${MAX_MANIFEST_BYTES} bytes`);
      const bytes = await readContained(root, found.real, found, MAX_MANIFEST_BYTES);
      if (!bytes) throw new Error(`${path} changed while reading it`);
      return new TextDecoder().decode(bytes);
    },
    async entries(path: string) {
      const absolute = onDisk(path);
      if (!absolute || !await isUnlinkedDirectory(root, absolute)) return [];
      return (await readdir(absolute, { withFileTypes: true }))
        .filter((entry) => entry.isFile() || entry.isDirectory())
        .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    },
  };
}

type Reader = ReturnType<typeof projectWorkspaceReader>;
type Index = ReturnType<typeof workspaceDependencyIndex>;

/** List only directories reachable by the globs. Retain core's depth-first order for duplicate names. */
async function loadProjects(reader: Reader, root: string, file: string): Promise<Index> {
  const visit = workspaceTraversal(parsePnpmWorkspace(await reader.readText(file) ?? '', file).packages);
  interface Folder { dir: string; rel: string; read: boolean; children: Folder[] }
  const first: Folder = { dir: root, rel: '', read: true, children: [] };
  let level = [first];
  while (level.length) {
    const next: Folder[] = [];
    const listings = await mapLimit(level, READ_CONCURRENCY, (folder) => reader.entries(folder.dir));
    level.forEach((folder, i) => {
      for (const entry of listings[i]!) {
        if (!entry.isDirectory()) continue;
        const step = visit(folder.rel, entry.name);
        if (!step) continue;
        const child = { dir: workspacePath(root, step.child), rel: step.child, read: step.read, children: [] };
        folder.children.push(child);
        if (step.descend) next.push(child);
      }
    });
    level = next;
  }
  const selected: Folder[] = [];
  function collect(folder: Folder) {
    if (folder.read) selected.push(folder);
    folder.children.forEach(collect);
  }
  collect(first);
  const projects = await mapLimit(selected, READ_CONCURRENCY, async ({ dir, rel }) => {
    const manifest = workspaceManifest(dir, await reader.readText(workspacePath(dir, 'package.json')));
    return manifest && { dir, importer: rel || '.', manifest };
  });
  return workspaceDependencyIndex(projects.filter((project): project is WorkspaceProject => !!project));
}

export function diskWorkspaceLinks(root: string, warn: (message: string) => void = () => undefined) {
  const reader = projectWorkspaceReader(root);
  const roots = new Map<string, Promise<Index | undefined>>();
  async function lookup(dir: string): Promise<Index | undefined> {
    const file = workspacePath(dir, PNPM_WORKSPACE_FILE);
    if (!await reader.isFile(file)) return dir === '/' ? undefined : nearest(dirname(dir));
    try {
      return await loadProjects(reader, dir, file);
    } catch (error) {
      warn(`${file}: its projects could not be read (${(error as Error).message}); workspace: dependencies are not readable from the services in it.`);
      return undefined;
    }
  }
  function nearest(dir: string): Promise<Index | undefined> {
    const cached = roots.get(dir);
    if (cached) return cached;
    const index = lookup(dir);
    roots.set(dir, index);
    return index;
  }
  return async (dir: string) => {
    const index = await nearest(workspacePath('/', dir));
    const project = index?.byDir.get(dir);
    return index && project ? index.dependenciesOf(project).map((linked) => linked.dir) : [];
  };
}
