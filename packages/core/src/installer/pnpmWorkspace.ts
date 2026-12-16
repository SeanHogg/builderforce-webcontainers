/**
 * A pnpm workspace as pnpm reads it: `pnpm-workspace.yaml` at the workspace root (its `packages` globs, with `!`
 * exclusions and `**`, plus the install settings pnpm reads from there: `patchedDependencies` and
 * `onlyBuiltDependencies`), and the projects those globs find. A project is a directory holding a `package.json`;
 * the root is always one (importer `.`). The globs are matched as pnpm matches them, against `<dir>/package.json`,
 * so `dir/**` also takes `dir` itself. `node_modules` and `.git` are never walked.
 */
import { parse } from 'yaml';
import type { VirtualFileSystem } from '../vfs.js';
import { dirname, join } from '../paths.js';
import { pathBelow } from '../pathContainment.js';
import { globToRegExp } from '../glob.js';
import type { PackageJson } from './spec.js';

export const PNPM_WORKSPACE_FILE = 'pnpm-workspace.yaml';

export interface PnpmWorkspaceConfig {
  /** The `packages` globs as written (`!` marks an exclusion). */
  packages: string[];
  /** `name@version` (or `name`) → the patch file, relative to the workspace root. */
  patchedDependencies: Record<string, string>;
  /** The packages whose install scripts may run; undefined when the file does not say (then none run). */
  onlyBuiltDependencies?: string[];
}

export interface WorkspaceProject {
  /** Absolute directory. */
  dir: string;
  /** The importer key the lockfile uses: `.` for the root, else the workspace-relative path (`api`, `packages/x`). */
  importer: string;
  manifest: PackageJson;
}

/** The slice of a file system the workspace is read through (a VirtualFileSystem, or a process's view of one). */
export type WorkspaceReader = Pick<VirtualFileSystem, 'isFile' | 'readText' | 'entries'>;

const NEVER_WALKED = new Set(['node_modules', '.git']);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const stringList = (value: unknown): string[] | undefined => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined);

/** Parse `pnpm-workspace.yaml`. A file that is not YAML, or not a mapping, is an error naming the file. */
export function parsePnpmWorkspace(text: string, file = PNPM_WORKSPACE_FILE): PnpmWorkspaceConfig {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (error) {
    throw new Error(`${file} is not valid YAML: ${(error as Error).message}`);
  }
  if (doc === null || doc === undefined) doc = {};
  if (!isRecord(doc)) throw new Error(`${file} must be a YAML mapping.`);
  const patched: Record<string, string> = {};
  if (isRecord(doc.patchedDependencies)) for (const [key, path] of Object.entries(doc.patchedDependencies)) if (typeof path === 'string') patched[key] = path;
  return { packages: stringList(doc.packages) ?? [], patchedDependencies: patched, onlyBuiltDependencies: stringList(doc.onlyBuiltDependencies) };
}

/** The nearest directory at or above `from` that holds `pnpm-workspace.yaml`. */
export function findWorkspaceRoot(fs: WorkspaceReader, from: string): string | undefined {
  for (let dir = join('/', from); ; dir = dirname(dir)) {
    if (fs.isFile(join(dir, PNPM_WORKSPACE_FILE))) return dir;
    if (dir === '/') return undefined;
  }
}

/** A glob as written (`./api`, `packages/*`, `dir/`): no leading `./`, no trailing `/`. */
const normalizeGlob = (pattern: string): string => pattern.trim().replace(/^\.\/+/, '').replace(/\/+$/, '').replace(/^\.$/, '');

/** Whether the workspace-relative directory `rel` (`''` is the root) matches `pattern`, the way pnpm matches it: as `<pattern>/package.json`. */
export function workspaceGlobMatches(rel: string, pattern: string): boolean {
  const glob = normalizeGlob(pattern);
  const file = rel ? `${rel}/package.json` : 'package.json';
  return globToRegExp(glob ? `${glob}/package.json` : 'package.json').test(file);
}

/** Could a directory strictly below `rel` match `pattern`? (Only those directories are walked.) */
function mayContain(rel: string, pattern: string): boolean {
  const segments = normalizeGlob(pattern).split('/').filter(Boolean);
  const dirs = rel ? rel.split('/') : [];
  for (let i = 0; i < dirs.length; i++) {
    const segment = segments[i];
    if (segment === undefined) return false;
    if (segment === '**') return true;
    if (!globToRegExp(segment).test(dirs[i]!)) return false;
  }
  return segments.length > dirs.length;
}

function readManifest(fs: WorkspaceReader, dir: string): PackageJson | undefined {
  const text = fs.readText(join(dir, 'package.json'));
  if (text === undefined) return undefined;
  try {
    const parsed = JSON.parse(text) as unknown;
    return isRecord(parsed) ? (parsed as PackageJson) : undefined;
  } catch {
    throw new Error(`${join(dir, 'package.json')} is not valid JSON.`);
  }
}

/**
 * The workspace's projects: the root (when it has a package.json), then every directory the `packages` globs take and
 * no `!` glob excludes, in walk order (sorted by name, parents first).
 */
export function workspaceProjects(fs: WorkspaceReader, root: string, patterns: readonly string[]): WorkspaceProject[] {
  const base = join('/', root);
  const include = patterns.filter((p) => !p.trim().startsWith('!'));
  const exclude = patterns.filter((p) => p.trim().startsWith('!')).map((p) => p.trim().slice(1));
  const projects: WorkspaceProject[] = [];
  const rootManifest = readManifest(fs, base);
  if (rootManifest) projects.push({ dir: base, importer: '.', manifest: rootManifest });
  const walk = (dir: string, rel: string) => {
    for (const entry of fs.entries(dir)) {
      if (entry.kind !== 'directory' || NEVER_WALKED.has(entry.name)) continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const child = join(dir, entry.name);
      const excluded = exclude.some((pattern) => workspaceGlobMatches(childRel, pattern));
      if (!excluded && include.some((pattern) => workspaceGlobMatches(childRel, pattern))) {
        const manifest = readManifest(fs, child);
        if (manifest) projects.push({ dir: child, importer: childRel, manifest });
      }
      // An exclusion that ends in `/**` takes everything below too: its subtree is never walked.
      if (excluded && exclude.some((pattern) => /\/\*\*$/.test(normalizeGlob(pattern)) && workspaceGlobMatches(childRel, pattern))) continue;
      if (include.some((pattern) => mayContain(childRel, pattern))) walk(child, childRel);
    }
  };
  walk(base, '');
  return projects;
}

/** The importer key of `dir` inside the workspace `root` (`.` for the root itself); undefined outside it. */
export function importerOf(root: string, dir: string): string | undefined {
  const below = pathBelow(join('/', root), join('/', dir));
  if (below === undefined) return undefined;
  return below === '/' ? '.' : below.slice(1);
}
