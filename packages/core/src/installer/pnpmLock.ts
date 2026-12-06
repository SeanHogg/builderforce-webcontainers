/**
 * pnpm-lock.yaml (lockfileVersion 9.x) → what the resolver already consumes from package-lock.json:
 * the locked manifests by registry name, plus the exact version the root importer locked for each of
 * its dependencies. Reading it lets an install of a pnpm project skip every packument request.
 *
 * The lock stores no `bin`, `hasInstallScript` or `license`: `relinkBins` reads `bin` from the
 * unpacked package.json, so bins survive; `markInstallScripts` (installScripts.ts) learns
 * `hasInstallScript` from the unpacked package.json.
 */
import { parse } from 'yaml';
import type { PackageManifest } from './registry.js';
import { registryFor, type NpmConfig } from './npmrc.js';
import { valid } from './semver.js';

export interface PnpmLock {
  /** Locked manifests by registry package name (same shape as `lockedManifests`). */
  manifests: Map<string, PackageManifest[]>;
  /** Importer `.`: dependency name → the exact locked spec (`1.2.3`, or `npm:real-name@1.2.3` for an alias). */
  rootVersions: Map<string, string>;
}

export interface PnpmLockOptions {
  registry: string;
  npmrc?: NpmConfig;
}

type Rec = Record<string, unknown>;
const isRec = (value: unknown): value is Rec => typeof value === 'object' && value !== null && !Array.isArray(value);
const strings = (value: unknown): Record<string, string> | undefined => {
  if (!isRec(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, v] of Object.entries(value)) if (typeof v === 'string') out[key] = v;
  return Object.keys(out).length ? out : undefined;
};
const list = (value: unknown): string[] | undefined => (Array.isArray(value) && value.every((x) => typeof x === 'string') ? (value as string[]) : undefined);

/** `1.2.3(react@18.3.1)(typescript@5.4.5)` → `1.2.3`; the peer suffix is part of pnpm's key, not of the version. */
const stripPeers = (text: string): string => {
  const cut = text.indexOf('(');
  return cut < 0 ? text : text.slice(0, cut);
};

/** `@scope/name@1.2.3` → `{ name, version }`; undefined for anything without a semver version (git, tarball URL, link). */
function splitKey(id: string): { name: string; version: string } | undefined {
  const at = id.lastIndexOf('@');
  if (at <= 0) return undefined;
  const version = id.slice(at + 1);
  return valid(version) ? { name: id.slice(0, at), version } : undefined;
}

/**
 * A dependency value as `spec.ts` reads it: the exact version, or `npm:real-name@version` when the
 * installed name is not the registry name. undefined for `link:` / `file:` / URL values.
 */
function dependencyValue(raw: string): string | undefined {
  const value = stripPeers(raw.startsWith('npm:') ? raw.slice(4) : raw);
  if (valid(value)) return value;
  return splitKey(value) ? `npm:${value}` : undefined;
}

/**
 * A snapshot's dependencies as exact specs. A value that is not a registry version (a git or URL
 * dependency, a `link:`) stays as written, so `spec.ts` rejects it exactly as it does for a registry
 * packument, instead of the dependency vanishing from the tree.
 */
function exactDependencies(record: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!record) return undefined;
  const out: Record<string, string> = {};
  for (const [name, raw] of Object.entries(record)) out[name] = dependencyValue(raw) ?? raw;
  return Object.keys(out).length ? out : undefined;
}

/** v9 snapshot dependencies include the peers pnpm resolved; leave them to `tree.ts`'s peer placement, or variants of one package would disagree. */
function withoutPeers(record: Record<string, string>, peers: Record<string, string> | undefined): Record<string, string> | undefined {
  const kept = Object.fromEntries(Object.entries(record).filter(([name]) => !peers || !Object.hasOwn(peers, name)));
  return Object.keys(kept).length ? kept : undefined;
}

function tarballOf(name: string, version: string, resolution: Rec, options: PnpmLockOptions): string {
  if (typeof resolution.tarball === 'string' && resolution.tarball) return resolution.tarball;
  const registry = registryFor(options.npmrc, name, options.registry.replace(/\/+$/, '')).replace(/\/+$/, '');
  return `${registry}/${name}/-/${name.replace(/^@[^/]+\//, '')}-${version}.tgz`;
}

export function parsePnpmLock(text: string | undefined, options: PnpmLockOptions): PnpmLock | undefined {
  if (!text) return undefined;
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return undefined;
  }
  if (!isRec(doc) || !String(doc.lockfileVersion ?? '').startsWith('9.')) return undefined;
  const packages = isRec(doc.packages) ? doc.packages : {};
  const snapshots = isRec(doc.snapshots) ? doc.snapshots : {};

  // Snapshot variants of one name@version differ only in their peers: collapse them (first wins per dependency).
  const deps = new Map<string, { dependencies: Record<string, string>; optionalDependencies: Record<string, string> }>();
  for (const [key, snapshot] of Object.entries(snapshots)) {
    if (!isRec(snapshot)) continue;
    const id = stripPeers(key);
    const entry = deps.get(id) ?? { dependencies: {}, optionalDependencies: {} };
    entry.dependencies = { ...exactDependencies(strings(snapshot.dependencies)), ...entry.dependencies };
    entry.optionalDependencies = { ...exactDependencies(strings(snapshot.optionalDependencies)), ...entry.optionalDependencies };
    deps.set(id, entry);
  }

  const manifests = new Map<string, PackageManifest[]>();
  for (const [key, raw] of Object.entries(packages)) {
    const id = stripPeers(key);
    const parts = splitKey(id);
    if (!parts || !isRec(raw) || !isRec(raw.resolution)) continue;
    const { resolution } = raw;
    const integrity = typeof resolution.integrity === 'string' ? resolution.integrity : undefined;
    if (!integrity && typeof resolution.tarball !== 'string') continue; // a directory or git checkout, not a registry tarball
    const own = deps.get(id);
    const bundled = raw.bundledDependencies ?? raw.bundleDependencies;
    const peers = strings(raw.peerDependencies);
    const manifest: PackageManifest = {
      name: parts.name,
      version: parts.version,
      dependencies: own && withoutPeers(own.dependencies, peers),
      optionalDependencies: own && withoutPeers(own.optionalDependencies, peers),
      peerDependencies: peers,
      peerDependenciesMeta: isRec(raw.peerDependenciesMeta) ? (raw.peerDependenciesMeta as PackageManifest['peerDependenciesMeta']) : undefined,
      bundledDependencies: bundled === true || list(bundled) ? (bundled as string[] | boolean) : undefined,
      engines: strings(raw.engines),
      os: list(raw.os),
      cpu: list(raw.cpu),
      deprecated: typeof raw.deprecated === 'string' ? raw.deprecated : undefined,
      dist: { tarball: tarballOf(parts.name, parts.version, resolution, options), integrity },
    };
    const others = manifests.get(parts.name) ?? [];
    others.push(manifest);
    manifests.set(parts.name, others);
  }

  const rootVersions = new Map<string, string>();
  const importers = isRec(doc.importers) ? doc.importers : {};
  const root = importers['.'];
  if (isRec(root)) {
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const section = root[field];
      if (!isRec(section)) continue;
      for (const [name, entry] of Object.entries(section)) {
        const version = isRec(entry) && typeof entry.version === 'string' ? dependencyValue(entry.version) : undefined;
        if (version) rootVersions.set(name, version);
      }
    }
  }
  return { manifests, rootVersions };
}
