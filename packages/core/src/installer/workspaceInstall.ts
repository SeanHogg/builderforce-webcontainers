/**
 * `pnpm install` in a pnpm workspace: read `pnpm-workspace.yaml`, find its projects, select them with `--filter`
 * (workspaceFilter.ts; none: every project), parse the root pnpm-lock.yaml ONCE, and install each selected project
 * (importer) in dependency order with `installPackages`, from that importer's lock block. Each project gets the
 * layout the installer already uses (its own `node_modules`, npm-style, workspace dependencies copied in like a
 * `link:`), so each resolves as Node expects; every project shares one package cache, so a package several
 * projects use downloads once.
 *
 * - `frozenLockfile`: there must be a lock, every selected project's package.json must match its importer block
 *   (importerDrift.ts; all disagreements are reported together, before anything is installed), and a dependency the
 *   lock lacks fails instead of reaching the registry.
 * - `ignoreScripts`: no lifecycle script runs. Otherwise (with a `scriptRunner`) only the packages
 *   `onlyBuiltDependencies` names run theirs; none when the workspace names none.
 * - `patchedDependencies` (pnpm-workspace.yaml, else the lock's): every declared patch file is read up front
 *   (packagePatches.ts), and each matching registry package is patched after it is unpacked (applyPatch.ts). A hunk
 *   that does not apply fails the install, naming the patch, the file and the hunk.
 */
import { join } from '../paths.js';
import { installPackages, type InstallOptions, type InstallResult } from './install.js';
import { parsePnpmLock } from './pnpmLock.js';
import { parsePnpmWorkspace, PNPM_WORKSPACE_FILE, workspaceProjects, type WorkspaceProject } from './pnpmWorkspace.js';
import { selectProjects } from './workspaceFilter.js';
import { importerDrift } from './importerDrift.js';
import { createMemoryCache, DEFAULT_REGISTRY } from './registry.js';
import { loadPackagePatches } from './packagePatches.js';

export interface WorkspaceInstallOptions extends Omit<InstallOptions, 'cwd' | 'add' | 'saveDev' | 'ci' | 'workspace' | 'scripts' | 'scriptAllowlist'> {
  /** The workspace root: the directory holding pnpm-workspace.yaml (with `standalone`: the lone project). */
  root: string;
  /** Where the command ran: `--filter` paths are relative to it. Default the root. */
  from?: string;
  /** `--filter` values. None: every project. */
  filters?: readonly string[];
  /** `--frozen-lockfile`. */
  frozenLockfile?: boolean;
  /** `--ignore-scripts`. */
  ignoreScripts?: boolean;
  /**
   * `root` is a lone project with no `pnpm-workspace.yaml`: a workspace of one (importer `.` of its own
   * pnpm-lock.yaml), so `--frozen-lockfile` holds there too.
   */
  standalone?: boolean;
  /** Before each project's install. */
  onProject?(project: WorkspaceProject, index: number, total: number): void;
}

/** A frozen install whose package.json files and lock disagree. Nothing was installed. */
export class OutdatedLockfileError extends Error {
  constructor(readonly drift: readonly string[]) {
    super(`pnpm-lock.yaml is not up to date with the workspace's package.json files (--frozen-lockfile):\n  ${drift.join('\n  ')}`);
    this.name = 'OutdatedLockfileError';
  }
}

export interface WorkspaceInstallResult {
  /** Each installed project, in install order. */
  projects: Array<{ project: WorkspaceProject; result: InstallResult }>;
  added: number;
  removed: number;
  total: number;
  warnings: string[];
}

export async function installWorkspace(options: WorkspaceInstallOptions): Promise<WorkspaceInstallResult> {
  const { fs, root } = options;
  const configFile = join(root, PNPM_WORKSPACE_FILE);
  const configText = fs.readText(configFile) ?? (options.standalone ? '' : undefined);
  if (configText === undefined) throw new Error(`No ${PNPM_WORKSPACE_FILE} in ${root}.`);
  const config = parsePnpmWorkspace(configText, configFile);
  const all = workspaceProjects(fs, root, config.packages);
  const lockText = fs.readText(join(root, 'pnpm-lock.yaml'));
  const lock = parsePnpmLock(lockText, { registry: options.registry ?? options.npmrc?.registry ?? DEFAULT_REGISTRY, npmrc: options.npmrc });
  if (options.frozenLockfile && !lock) {
    throw new Error(lockText === undefined ? `--frozen-lockfile needs ${join(root, 'pnpm-lock.yaml')}.` : `--frozen-lockfile: ${join(root, 'pnpm-lock.yaml')} is not a lockfileVersion 9 pnpm lock.`);
  }

  const { projects: selected, unmatched } = selectProjects(all, options.filters ?? [], root, options.from ?? root);
  const warnings = unmatched.map((raw) => `--filter "${raw}" matched no project in the workspace`);
  if (options.frozenLockfile) {
    const drift = selected.flatMap((project) => importerDrift(project.importer, project.manifest, lock!.importers.get(project.importer), lock!.overrides, lock!.autoInstallPeers));
    if (drift.length) throw new OutdatedLockfileError(drift);
  }

  // The YAML's declarations win; the lock's fill in what it lacks. A missing patch file fails before anything installs.
  const patches = loadPackagePatches(fs, root, { ...lock?.patchedDependencies, ...config.patchedDependencies });
  const byName = new Map(all.filter((p) => typeof p.manifest.name === 'string').map((p) => [p.manifest.name!, p]));
  const runScripts = !options.ignoreScripts && !!options.scriptRunner;
  const cache = options.cache ?? createMemoryCache(); // one store for every project: a shared package downloads once
  const out: WorkspaceInstallResult = { projects: [], added: 0, removed: 0, total: 0, warnings };
  for (const [index, project] of selected.entries()) {
    options.signal?.throwIfAborted();
    options.onProject?.(project, index, selected.length);
    const result = await installPackages({
      ...options,
      cache,
      cwd: project.dir,
      scripts: runScripts ? 'run' : 'skip',
      scriptAllowlist: runScripts ? (config.onlyBuiltDependencies ?? []) : undefined,
      scriptRunner: runScripts ? options.scriptRunner : undefined,
      workspace: { root, importer: project.importer, projects: byName, lock, frozen: !!options.frozenLockfile, patches },
    });
    out.projects.push({ project, result });
    out.added += result.added;
    out.removed += result.removed;
    out.total += result.total;
    warnings.push(...result.warnings);
  }
  return out;
}
