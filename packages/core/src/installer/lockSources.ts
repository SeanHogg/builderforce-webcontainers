/**
 * "What is locked" for an install, and which lock the project owns:
 *
 * - pnpm-lock.yaml, when it parses, is THE resolution source on every plain install (first or later,
 *   even beside a package-lock.json), and no package-lock.json is written next to it: it is a pnpm project.
 * - `npm ci` reads package-lock.json only (it needs that file; a pnpm lock alone fails as it always did).
 * - Otherwise package-lock.json, which also supplies the root versions, so a second install keeps them.
 *
 * Every source ends up as the same manifests-by-name map plus the root's exact versions.
 */
import type { VirtualFileSystem } from '../vfs.js';
import { join } from '../paths.js';
import type { PackageManifest } from './registry.js';
import type { NpmConfig } from './npmrc.js';
import { LOCAL_RESOLVED, lockedManifests, parseLockfile, type Lockfile } from './lockfile.js';
import { parsePnpmLock } from './pnpmLock.js';
import { parseDependency, type ParsedSpec } from './spec.js';
import { satisfies, valid, validRange } from './semver.js';
import { nativeEntryOf } from './nativeAddons.js';

export interface LockSources {
  /** package-lock.json, when it parsed (the only lock `npm ci` accepts). */
  lock?: Lockfile;
  locked: Map<string, PackageManifest[]>;
  /** Root dependency name → exact locked spec (`1.2.3`, or `npm:real-name@1.2.3` for an alias). */
  rootVersions: Map<string, string>;
  /** Whether the install writes package-lock.json: not for a pnpm project, whose lock is pnpm-lock.yaml. */
  writeLock: boolean;
}

/** The wasm twin of a native package, asked for under the original's name, whose releases track the original's versions. */
const tracksOriginal = (spec: ParsedSpec): boolean => {
  const twin = nativeEntryOf(spec.name)?.wasm;
  return !!twin && !twin.anyVersion && twin.name === spec.registryName;
};

/**
 * A root dependency resolved against the exact version the lock chose, so the root gets what was
 * installed even when several locked versions satisfy the range. Pinned too: a wasm twin (to the
 * original package's locked version, so the root twin matches the nested ones) and a dist-tag or
 * `catalog:` range (the lock has the exact version). A lock that no longer fits package.json (another
 * package, a range the locked version fails) leaves the spec alone.
 */
export function pinRootSpec(spec: ParsedSpec, rootVersions: Map<string, string>): ParsedSpec {
  const value = rootVersions.get(spec.name);
  if (!value) return spec;
  const pinned = parseDependency(spec.name, value);
  const twin = tracksOriginal(spec);
  if (pinned.registryName !== spec.registryName && !(twin && pinned.registryName === spec.name)) return spec;
  const range = spec.range || '*';
  if (validRange(range) ? !satisfies(pinned.range, range) : !valid(pinned.range)) return spec;
  return { ...spec, range: pinned.range };
}

const ROOT_ENTRY = /^node_modules\/((?:@[^/]+\/)?[^/]+)$/;

/** The versions package-lock.json installed at the top level: `name` → `1.2.3`, or `npm:real@1.2.3` when the entry is another package (an alias or a wasm twin). */
export function lockRootVersions(lock: Lockfile): Map<string, string> {
  const out = new Map<string, string>();
  for (const [location, entry] of Object.entries(lock.packages)) {
    const name = ROOT_ENTRY.exec(location)?.[1];
    if (!name || !entry.version || entry.resolved?.startsWith(LOCAL_RESOLVED)) continue;
    out.set(name, entry.name && entry.name !== name ? `npm:${entry.name}@${entry.version}` : entry.version);
  }
  return out;
}

export function loadLockSources(fs: VirtualFileSystem, base: string, registry: string, npmrc: NpmConfig | undefined, ci = false): LockSources {
  const lock = parseLockfile(fs.readText(join(base, 'package-lock.json')));
  const pnpm = ci ? undefined : parsePnpmLock(fs.readText(join(base, 'pnpm-lock.yaml')), { registry, npmrc });
  if (pnpm) return { lock, locked: pnpm.manifests, rootVersions: pnpm.rootVersions, writeLock: false };
  return { lock, locked: lockedManifests(lock), rootVersions: lock ? lockRootVersions(lock) : new Map(), writeLock: true };
}
