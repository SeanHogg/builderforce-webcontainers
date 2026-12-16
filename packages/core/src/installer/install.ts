/**
 * `npm install` into the virtual file system: read package.json, resolve the
 * tree (lockfile first, registry second), prune what is no longer wanted, unpack
 * what is missing, link `.bin`, write package-lock.json.
 *
 * Install scripts (`preinstall`/`install`/`postinstall`) are NOT run by default:
 * nearly all of them compile native addons (node-gyp) or download platform
 * binaries, neither of which can work in a browser, and running the rest means
 * executing arbitrary package code at install time. Packages that declare them
 * are reported in `warnings`. `scripts: 'run'` (with a `scriptRunner` and an
 * optional allowlist) opts in (installScripts.ts). A package that needs a native
 * addon is mapped to its WebAssembly twin (nativeAddons.ts) or reported.
 */
import type { Gunzip } from './gunzip.js';
import type { VirtualFileSystem } from '../vfs.js';
import { join } from '../paths.js';
import { RegistryClient, type FetchLike, type PackageCache, type PackageManifest, type Packument } from './registry.js';
import type { NpmConfig } from './npmrc.js';
import { parseInstallSpec, sortObject, type PackageJson, type ParsedSpec } from './spec.js';
import { childLocation, parentLocation, resolveTree, type ResolvedPackage } from './tree.js';
import { buildLockfile, lockMatchesPackage, pickLocked, type Lockfile } from './lockfile.js';
import { loadLockSources, pinRootSpec } from './lockSources.js';
import { maxSatisfying, satisfies, validRange, valid } from './semver.js';
import { linkBins } from './bins.js';
import type { CodeScanner, ScanIncompletePolicy } from '../system/codeScanner.js';
import { handleNativeNeed, nativeNeedOf, type NativeMode, type NativeReason } from './nativeAddons.js';
import { markInstallScripts, runInstallScripts, type ScriptMode, type ScriptRunner } from './installScripts.js';
import { copyLocalPackage, localPicks } from './localPicks.js';
import { InstallBlockedError, unpackTarball, type UnpackContext } from './unpack.js';
import type { WorkspaceInstallContext } from './workspaceLinks.js';
import { applyPackagePatch, patchedId, patchesForTree, readAppliedPatches, writeAppliedPatches } from './packagePatches.js';

// Unpacking moved to unpack.ts; these stay importable from here.
export { InstallBlockedError, unpackTarball, type UnpackContext };

export interface InstallProgress {
  phase: 'resolve' | 'fetch' | 'script' | 'done';
  /** `name@version` being worked on. */
  package?: string;
  done: number;
  total: number;
}

export interface InstallOptions {
  fs: VirtualFileSystem;
  fetch: FetchLike;
  registry?: string;
  /** `.npmrc` settings: scoped registries and auth tokens. */
  npmrc?: NpmConfig;
  cache?: PackageCache;
  /** The project directory holding package.json. Default `/`. */
  cwd?: string;
  /** Specs to add first, as `npm install <spec…>` does (`react`, `zod@^3`, `@scope/x@next`). */
  add?: string[];
  /** Save added specs to devDependencies. */
  saveDev?: boolean;
  /** `npm ci`: install exactly what the lockfile says; fail when it is missing or stale. */
  ci?: boolean;
  /** Leave devDependencies out. */
  production?: boolean;
  /** Parallel downloads. Default 8. */
  concurrency?: number;
  /** Decompresses each tarball. Default: fflate. The browser passes the platform's native gunzip (several times faster). */
  gunzip?: Gunzip;
  signal?: AbortSignal;
  onProgress?(progress: InstallProgress): void;
  /** Scans each package's files BEFORE anything is written; a block / quarantine verdict refuses the package. */
  scanner?: CodeScanner;
  /** A scan that could not finish: `warn` (default) installs and warns, `refuse` throws {@link InstallBlockedError}. */
  onScanIncomplete?: ScanIncompletePolicy;
  /**
   * Install scripts (`preinstall`/`install`/`postinstall`): `skip` (default) leaves them unrun and
   * warns; `run` runs them through `scriptRunner`, in the packages unpacked this run.
   */
  scripts?: ScriptMode;
  /** With `scripts: 'run'`: only these package names run scripts. Default: every package that has them. */
  scriptAllowlist?: string[];
  /** How one script runs (the npm program supplies the runtime's spawn). Required for `scripts: 'run'`. */
  scriptRunner?: ScriptRunner;
  /** What a script prints, as it prints it (the install's log channel). */
  onScriptOutput?(id: string, stream: 'stdout' | 'stderr', data: string): void;
  /** A package that needs a native addon and has no WebAssembly twin: `warn` (default) or throw `NativeAddonError`. */
  nativeAddons?: NativeMode;
  /**
   * This install is one project (importer) of a pnpm workspace (`installWorkspace` sets it): the lock is the
   * workspace root's importer block, `workspace:` dependencies link to the workspace's projects, and a package the
   * workspace patches (`patchedDependencies`) is patched after it is unpacked.
   */
  workspace?: WorkspaceInstallContext;
}

export interface InstallResult {
  /** Packages unpacked this run. */
  added: number;
  /** Packages removed (no longer in the tree, or replaced by another version). */
  removed: number;
  /** Packages in the tree. */
  total: number;
  /** Top-level bins: name → absolute path of the script. */
  bins: Record<string, string>;
  lockfile: Lockfile;
  warnings: string[];
}

/** Highest version allowed by `range` (or a dist-tag), preferring `latest` as npm does. */
export function chooseVersion(packument: Packument, range: string): string {
  const tags = packument['dist-tags'] ?? {};
  const r = range || '*';
  if (!validRange(r)) {
    const tagged = tags[r];
    if (tagged && packument.versions[tagged]) return tagged;
    throw new Error(`No version of ${packument.name} is tagged "${range}".`);
  }
  const latest = tags.latest;
  if (latest && packument.versions[latest] && satisfies(latest, r)) return latest;
  const best = maxSatisfying(Object.keys(packument.versions), r);
  if (!best) throw new Error(`No matching version found for ${packument.name}@${range}.`);
  return best;
}

async function pool<T>(items: T[], size: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await run(items[next++]!);
  });
  await Promise.all(workers);
}

function readJson<T>(fs: VirtualFileSystem, path: string): T | undefined {
  try {
    const text = fs.readText(path);
    return text === undefined ? undefined : (JSON.parse(text) as T);
  } catch {
    return undefined;
  }
}

const writeJson = (fs: VirtualFileSystem, path: string, value: unknown) => fs.writeFile(path, JSON.stringify(value, null, 2) + '\n');

/** What is on disk now: location → `name@version`. */
function installedPackages(fs: VirtualFileSystem, base: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (loc: string) => {
    const nm = join(base, loc, 'node_modules');
    const names: string[] = [];
    for (const entry of fs.readdir(nm)) {
      if (entry.startsWith('.')) continue;
      if (entry.startsWith('@')) for (const sub of fs.readdir(join(nm, entry))) names.push(`${entry}/${sub}`);
      else names.push(entry);
    }
    for (const name of names) {
      const at = childLocation(loc, name);
      const pkg = readJson<PackageJson>(fs, join(base, at, 'package.json'));
      out.set(at, `${pkg?.name ?? ''}@${pkg?.version ?? ''}`);
      walk(at);
    }
  };
  walk('');
  return out;
}

async function addSpecs(client: RegistryClient, pkg: PackageJson, specs: string[], dev: boolean): Promise<void> {
  const save = dev ? 'devDependencies' : 'dependencies';
  const other = dev ? 'dependencies' : 'devDependencies';
  for (const raw of specs) {
    const spec: ParsedSpec = parseInstallSpec(raw);
    let saved = spec.range;
    if (!saved || !validRange(saved)) saved = `^${chooseVersion(await client.packument(spec.registryName), saved || 'latest')}`;
    else if (valid(saved)) saved = `^${valid(saved)}`;
    if (spec.registryName !== spec.name) saved = `npm:${spec.registryName}@${saved}`;
    pkg[save] = sortObject({ ...(pkg[save] ?? {}), [spec.name]: saved });
    if (pkg[other]?.[spec.name]) {
      const rest = { ...pkg[other] };
      delete rest[spec.name];
      pkg[other] = rest;
    }
  }
}

export async function installPackages(options: InstallOptions): Promise<InstallResult> {
  const { fs, signal } = options;
  const base = join('/', options.cwd ?? '/');
  const pkgPath = join(base, 'package.json');
  const warnings: string[] = [];
  const client = new RegistryClient({ fetch: options.fetch, registry: options.registry ?? options.npmrc?.registry, npmrc: options.npmrc, cache: options.cache, signal });
  const progress = (p: InstallProgress) => options.onProgress?.(p);

  let pkg = readJson<PackageJson>(fs, pkgPath);
  if (!pkg) {
    if (fs.isFile(pkgPath)) throw new Error(`${pkgPath} is not valid JSON.`);
    if (!options.add?.length) throw new Error(`No package.json in ${base}.`);
    pkg = {};
  }
  if (options.add?.length) {
    await addSpecs(client, pkg, options.add, options.saveDev ?? false);
    writeJson(fs, pkgPath, pkg);
  }

  const { workspace } = options;
  const { lock, locked, rootVersions, rootLinks, writeLock } = loadLockSources(fs, base, client.registry, options.npmrc, options.ci, workspace);
  if (options.ci) {
    if (!lock) throw new Error('npm ci needs a package-lock.json (lockfileVersion 2 or 3).');
    if (!lockMatchesPackage(lock, pkg)) throw new Error('package.json and package-lock.json are out of sync. Run npm install to update the lockfile.');
    fs.rm(join(base, 'node_modules'));
  }

  const picks = new Map<string, Promise<PackageManifest>>();
  const { pickLocal, pickWorkspace } = localPicks(fs, base, workspace);
  /** A dependency missing from the lock fails instead of reaching the registry: `npm ci`, `pnpm install --frozen-lockfile`. */
  const lockedOnly = options.ci ? 'package-lock.json. Run npm install to update it.' : workspace?.frozen ? 'pnpm-lock.yaml (--frozen-lockfile).' : undefined;
  const pick = (declared: ParsedSpec, owner?: ResolvedPackage): Promise<PackageManifest> => {
    const lockedLink = owner ? undefined : rootLinks.get(declared.name);
    if (lockedLink !== undefined || declared.workspace !== undefined) return pickWorkspace(declared, lockedLink);
    if (declared.local) return pickLocal(declared, owner);
    const spec = owner ? declared : pinRootSpec(declared, rootVersions); // the root gets exactly what the lock chose
    const key = `${spec.registryName}@${spec.range}`;
    let pending = picks.get(key);
    if (!pending) {
      const hit = pickLocked(locked, spec.registryName, spec.range);
      if (hit) pending = Promise.resolve(hit);
      else if (lockedOnly) pending = Promise.reject(new Error(`${key} is missing from ${lockedOnly}`));
      else pending = client.packument(spec.registryName).then((p) => {
        const manifest = p.versions[chooseVersion(p, spec.range)]!;
        return { ...manifest, name: manifest.name ?? spec.registryName };
      });
      pending.catch(() => undefined); // observed by whoever awaits it
      picks.set(key, pending);
    }
    return pending;
  };

  let resolved = 0;
  const tree = await resolveTree({
    root: pkg,
    pick,
    // A workspace project (or a dependency the lock links) is never on the registry; a locked-only install never asks it.
    prefetch: (spec) => void (spec.workspace !== undefined || rootLinks.has(spec.name) || pickLocked(locked, spec.registryName, spec.range) || lockedOnly || client.packument(spec.registryName).catch(() => undefined)),
    production: options.production,
    warn: (message) => warnings.push(message),
    onResolved: ({ name, version }) => progress({ phase: 'resolve', package: `${name}@${version}`, done: ++resolved, total: resolved }),
  });
  signal?.throwIfAborted();
  // A patched copy is `name@version(patch_hash=…)`: never kept in place of the unpatched one, nor the other way round.
  const patches = patchesForTree(tree.values(), workspace?.patches);
  const applied = readAppliedPatches(fs, base);

  // Prune: anything not in the tree, or there at another version (or with another patch), goes (shallow first).
  let removed = 0;
  for (const [location, id] of [...installedPackages(fs, base)].sort(([a], [b]) => a.length - b.length)) {
    const dir = join(base, location);
    if (!fs.exists(dir)) continue; // went with an enclosing package
    const want = tree.get(location);
    if (!want || patchedId(id, applied.get(location)) !== patchedId(`${want.manifest.name}@${want.manifest.version}`, patches.get(location)?.hash)) {
      fs.rm(dir);
      removed++;
    }
  }

  // A local directory is copied again on every install (also under `ci`): its source may have changed.
  const missing = [...tree.values()].filter((node) => node.manifest.localDir || !fs.isFile(join(base, node.location, 'package.json')));
  let fetched = 0;
  const shipped = new Map<string, string[]>();
  const installOne = async (node: ResolvedPackage): Promise<void> => {
    signal?.throwIfAborted();
    applied.delete(node.location); // replaced below: unpatched until a patch is applied to it
    if (node.manifest.localDir) {
      // The project's own source, not a registry download: the code scanner does not gate it.
      copyLocalPackage(fs, node.manifest.localDir, join(base, node.location));
      progress({ phase: 'fetch', package: `${node.name}@${node.manifest.version}`, done: ++fetched, total: missing.length });
      return;
    }
    const paths = await unpackTarball(fs, join(base, node.location), await client.tarball(node.manifest), {
      scanner: options.scanner,
      onScanIncomplete: options.onScanIncomplete ?? 'warn',
      gunzip: options.gunzip,
      signal,
      name: node.name,
      version: node.manifest.version,
      warn: (message) => warnings.push(message),
    });
    const patch = patches.get(node.location);
    if (patch) {
      applyPackagePatch(fs, join(base, node.location), patch);
      applied.set(node.location, patch.hash);
    }
    shipped.set(node.location, paths);
    progress({ phase: 'fetch', package: `${node.name}@${node.manifest.version}`, done: ++fetched, total: missing.length });
  };
  try {
    await pool(missing, options.concurrency ?? 8, installOne);
  } finally {
    writeAppliedPatches(fs, base, applied); // even after a failure: the record follows what is on disk
  }

  const runScripts = options.scripts === 'run' && !!options.scriptRunner;
  if (options.scripts === 'run' && !options.scriptRunner) warnings.push(`scripts: 'run' needs a scriptRunner; install scripts were skipped`);
  markInstallScripts(fs, base, tree.values());
  for (const node of tree.values()) {
    const id = `${node.name}@${node.manifest.version}`;
    if (node.manifest.hasInstallScript && !runScripts) warnings.push(`skipped install scripts of ${id} (they cannot run in the browser)`);
    if (node.manifest.deprecated) warnings.push(`deprecated ${id}: ${node.manifest.deprecated}`);
    const reason: NativeReason | undefined = nativeNeedOf(node.name, shipped.get(node.location) ?? []);
    if (reason) handleNativeNeed({ name: node.name, version: node.manifest.version, optional: node.optional }, reason, options.nativeAddons ?? 'warn', (message) => warnings.push(message));
  }

  const bins = relinkBins(fs, base, tree);
  if (runScripts) {
    let started = 0;
    await runInstallScripts({
      fs,
      base,
      nodes: missing.filter((node) => node.manifest.hasInstallScript),
      allow: options.scriptAllowlist,
      run: options.scriptRunner!,
      signal,
      warn: (message) => warnings.push(message),
      onStart: (id) => progress({ phase: 'script', package: id, done: ++started, total: started }),
      onOutput: options.onScriptOutput,
    });
  }
  const lockfile = buildLockfile(pkg, tree);
  if (writeLock) writeJson(fs, join(base, 'package-lock.json'), lockfile); // a pnpm project's lock is pnpm-lock.yaml: no package-lock.json beside it
  progress({ phase: 'done', done: tree.size, total: tree.size });
  return { added: missing.length, removed, total: tree.size, bins, lockfile, warnings };
}

/** Rebuild every `.bin` directory from the tree; returns the top-level bins. */
function relinkBins(fs: VirtualFileSystem, base: string, tree: Map<string, ResolvedPackage>): Record<string, string> {
  const groups = new Map<string, ResolvedPackage[]>();
  for (const node of tree.values()) {
    const parent = parentLocation(node.location);
    groups.set(parent, [...(groups.get(parent) ?? []), node]);
  }
  fs.rm(join(base, 'node_modules/.bin'));
  let top: Record<string, string> = {};
  for (const [parent, nodes] of groups) {
    const binDir = join(base, parent, 'node_modules/.bin');
    const linked = linkBins(fs, binDir, nodes.map((n) => ({ dir: join(base, n.location), name: n.name, bin: readJson<PackageJson>(fs, join(base, n.location, 'package.json'))?.bin ?? n.manifest.bin })));
    if (parent === '') top = linked;
  }
  return top;
}
