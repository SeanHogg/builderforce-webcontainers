/**
 * Install lifecycle scripts (`preinstall`, `install`, `postinstall`), run after
 * the packages are unpacked and their bins linked. Opt-in: the installer's
 * `scripts: 'run'`, optionally limited by an allowlist of package names. The
 * installer never spawns anything itself; it is given a `ScriptRunner`, which
 * the npm program implements over the runtime's own spawn (`bfsh -c <script>`),
 * so a script is an ordinary process of this runtime, not a second mechanism.
 */
import type { VirtualFileSystem } from '../vfs.js';
import { join } from '../paths.js';
import type { ResolvedPackage } from './tree.js';
import type { PackageJson } from './spec.js';

export const INSTALL_STAGES = ['preinstall', 'install', 'postinstall'] as const;
export type InstallStage = (typeof INSTALL_STAGES)[number];

export interface ScriptRequest {
  /** `name@version` whose script this is. */
  package: string;
  stage: InstallStage;
  /** The script text from the package's `scripts`. */
  command: string;
  /** The package's directory (absolute). */
  cwd: string;
  /** Receives what the script prints, as it prints it. */
  onOutput(stream: 'stdout' | 'stderr', data: string): void;
}

/** Runs one script; resolves with its exit code. */
export type ScriptRunner = (request: ScriptRequest) => Promise<number>;

export type ScriptMode = 'run' | 'skip';

/** A non-optional package's install script failed (npm fails the install; so does this). */
export class InstallScriptError extends Error {
  constructor(
    readonly packageId: string,
    readonly stage: InstallStage,
    readonly exitCode: number,
  ) {
    super(`${packageId}: ${stage} script failed with exit code ${exitCode}.`);
    this.name = 'InstallScriptError';
  }
}

export interface InstallScriptOptions {
  fs: VirtualFileSystem;
  base: string;
  /** The packages unpacked this run (scripts of what was already installed do not run again). */
  nodes: readonly ResolvedPackage[];
  /** Only these package names run scripts; undefined: every package that has them. */
  allow?: readonly string[];
  run: ScriptRunner;
  signal?: AbortSignal;
  warn(message: string): void;
  onStart?(id: string, stage: InstallStage): void;
  onOutput?(id: string, stream: 'stdout' | 'stderr', data: string): void;
}

/** The lifecycle scripts the package on disk declares, by stage. */
export function scriptsOf(fs: VirtualFileSystem, dir: string): Partial<Record<InstallStage, string>> {
  try {
    const scripts = (JSON.parse(fs.readText(join(dir, 'package.json')) ?? '{}') as PackageJson).scripts ?? {};
    return Object.fromEntries(INSTALL_STAGES.filter((stage) => typeof scripts[stage] === 'string').map((stage) => [stage, scripts[stage]!]));
  } catch {
    return {};
  }
}

/** A lock that records no `hasInstallScript` (pnpm-lock) leaves it unknown: learn it from the unpacked package.json, so the warning, the script run and the written lockfile see it. */
export function markInstallScripts(fs: VirtualFileSystem, base: string, nodes: Iterable<ResolvedPackage>): void {
  for (const node of nodes) {
    if (node.manifest.hasInstallScript || node.manifest.localDir) continue;
    if (Object.keys(scriptsOf(fs, join(base, node.location))).length) node.manifest.hasInstallScript = true;
  }
}

/** Run each package's install scripts, dependencies before their dependents. */
export async function runInstallScripts(options: InstallScriptOptions): Promise<void> {
  const allowed = options.allow ? new Set(options.allow) : undefined;
  for (const node of [...options.nodes].reverse()) {
    if (allowed && !allowed.has(node.name)) continue;
    const dir = join(options.base, node.location);
    const scripts = scriptsOf(options.fs, dir);
    const id = `${node.name}@${node.manifest.version}`;
    for (const stage of INSTALL_STAGES) {
      const command = scripts[stage];
      if (!command) continue;
      options.signal?.throwIfAborted();
      options.onStart?.(id, stage);
      const code = await options.run({ package: id, stage, command, cwd: dir, onOutput: (stream, data) => options.onOutput?.(id, stream, data) });
      if (code === 0) continue;
      if (!node.optional) throw new InstallScriptError(id, stage, code);
      options.warn(`optional ${id}: ${stage} script failed with exit code ${code} (skipped)`);
      break; // an optional package whose script failed gets no later stage
    }
  }
}
