/**
 * Data-driven patches for packages whose real implementation cannot run in this
 * runtime. A patch maps a package name to `(exports, ctx) => exports`; the loader
 * applies it ONCE, when a process first loads that package's main entry (the
 * result is the module's cached `exports` from then on).
 *
 * A REPLACEMENT is for a package whose main entry cannot even load here (it
 * requires a native addon, and throws without one): the entry is not run at
 * all, and `(ctx) => exports` is the package.
 *
 * A new patch or replacement is a new entry here (or `registerModulePatch`),
 * never a branch in the loader.
 */
import { esbuildPatch } from './patches/esbuild.js';
import { parcelWatcherReplacement } from './patches/parcelWatcher.js';

export interface ModulePatchContext {
  /** The package the patch is for (the name in its `package.json`). */
  packageName: string;
  /** The host can run a child synchronously (`execFileSync`, `spawnSync`) — it is cross-origin isolated. */
  syncSpawn: boolean;
  /** The loading process's environment. */
  env: Record<string, string | undefined>;
}

export type ModulePatch = (exports: any, ctx: ModulePatchContext) => any;
export type ModulePatchRegistry = Map<string, ModulePatch>;

/** The patches every process gets. */
export const modulePatches: ModulePatchRegistry = new Map<string, ModulePatch>([
  ['esbuild', esbuildPatch],
  ['esbuild-wasm', esbuildPatch],
]);

export function registerModulePatch(name: string, patch: ModulePatch, registry: ModulePatchRegistry = modulePatches): void {
  registry.set(name, patch);
}

export interface ModuleReplacementContext {
  /** The package replaced (the name in its `package.json`). */
  packageName: string;
  /** The loading process's builtin (`fs`, `path`…): a replacement is written over the runtime's own Node surface. */
  builtin(name: string): any;
}

export type ModuleReplacement = (ctx: ModuleReplacementContext) => any;
export type ModuleReplacementRegistry = Map<string, ModuleReplacement>;

/** The replacements every process gets. */
export const moduleReplacements: ModuleReplacementRegistry = new Map<string, ModuleReplacement>([
  ['@parcel/watcher', parcelWatcherReplacement],
]);
