/**
 * The local directories a service links: ONE pure reading of both kinds of local link, shared by the
 * launcher server (which reads the linked packages with their service: `launcher/server/linkedRoots.ts`)
 * and the page's process views (which let an install and the Workers bundle read them: `node/linkedPackages.ts`),
 * so the two can never disagree about what a link is.
 *
 * 1. A `package.json` link (`"x": "link:../packages/x"`, `"x": "file:../packages/x"`): {@link localLinkTargets}.
 * 2. A tsconfig `paths` alias into a sibling folder (`"@a/x": ["../packages/a/src/index.ts"]`) with no
 *    dependency declared anywhere else: {@link tsconfigLinkTargets} gives the target PATHS (a file or a
 *    directory), {@link ownerCandidates} the directories to try for the package that owns one (the nearest
 *    ancestor holding a `package.json`; each side does the reading with its own file access).
 *    Only the SERVICE's own tsconfig counts: a linked package's tsconfig is never followed, because the
 *    bundler applies only the service's `paths`.
 *
 * No I/O and no containment judgement beyond the path arithmetic: the callers check that a target
 * exists, is a directory and lies where they allow. The server reads a linked directory ahead of the
 * rest of the project (it only reorders the reads; it does not require a `package.json` there); the
 * page's views additionally require a directory holding a `package.json`.
 */
import { jsonc } from './jsonc.js';

/** The most linked directories one service may add, so a pathological manifest cannot widen a read or a view without bound. */
export const MAX_LINKED_PACKAGES = 64;
/** Candidate directories probed for links, as a multiple of {@link MAX_LINKED_PACKAGES}: the launcher server and the page's views share the one budget. */
export const PROBES_PER_ROOT = 4;
/**
 * Directories looked at while finding the package that owns a tsconfig alias target, as a multiple of {@link MAX_LINKED_PACKAGES}
 * (a budget of its own, so it never eats the acceptance probes above). An owner is found within ~3 directories of a
 * target (`packages/x/src/walk` -> `packages/x/src` -> `packages/x`), each distinct directory is looked at once (ancestors
 * already resolved are cached), and up to 64 packages are linked: 64 x ~4 distinct directories each = 256 = 4 x 64.
 * Measured on the Builderforce api: 78 aliases, 46 owning packages, 105 directories.
 */
export const OWNER_WALK_PROBES_PER_ROOT = 4;
/** The largest `package.json` or tsconfig read for its links. */
export const MAX_MANIFEST_BYTES = 1024 * 1024;
/** The tsconfig a service's links are read from: the first of these that exists in its directory. */
export const TSCONFIG_NAMES = ['tsconfig.json', 'jsconfig.json'] as const;

export const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;
const LOCAL_SPEC = /^(?:link|file):(.+)$/;
const TARBALL = /\.(tgz|tar\.gz|tar)$/i;
/** An absolute path (POSIX, UNC or drive-letter): never a link target. */
const ABSOLUTE = /^(?:[\\/]|[A-Za-z]:)/;

/**
 * `spec` (a relative path) against the posix directory `from` (absolute, or relative to some root:
 * `''` is that root). Null when it climbs above a relative root; `from` absolute never climbs above `/`.
 */
function resolveLink(from: string, spec: string): string | null {
  const absolute = from.startsWith('/');
  const parts = from.split('/').filter(Boolean);
  for (const segment of spec.replace(/\\/g, '/').split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment !== '..') parts.push(segment);
    else if (parts.length > 0) parts.pop();
    else if (!absolute) return null;
  }
  return absolute ? `/${parts.join('/')}` : parts.join('/');
}

/**
 * The directories `manifest` (a parsed `package.json`, any value) links from the posix directory `fromDir`, in manifest
 * order (dependencies, devDependencies, optionalDependencies), possibly repeated, never `fromDir` itself.
 * Tarballs (`.tgz`/`.tar.gz`/`.tar`), absolute paths, non-string specs and links that climb above a relative `fromDir`
 * are dropped. A `workspace:` spec is not a path: it names a project of the pnpm workspace, which only a reader of the
 * workspace's project list can resolve, so it is left to `workspaceProjectLinks.ts`, which the launcher server and the
 * page's views both use.
 */
export function localLinkTargets(manifest: unknown, fromDir: string): string[] {
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) return [];
  const origin = resolveLink(fromDir, '.');
  const targets: string[] = [];
  for (const field of DEPENDENCY_FIELDS) {
    const dependencies = (manifest as Record<string, unknown>)[field];
    if (typeof dependencies !== 'object' || dependencies === null) continue;
    for (const spec of Object.values(dependencies as Record<string, unknown>)) {
      const match = typeof spec === 'string' ? LOCAL_SPEC.exec(spec) : null;
      const path = match?.[1];
      if (!path || TARBALL.test(path) || ABSOLUTE.test(path)) continue;
      const target = resolveLink(fromDir, path);
      if (target !== null && target !== origin) targets.push(target);
    }
  }
  return targets;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `path` is `dir` or lies inside it (`''` is a relative root that holds everything). */
function within(path: string, dir: string): boolean {
  if (dir === '' || path === dir) return true;
  return path.startsWith(dir.endsWith('/') ? dir : `${dir}/`);
}

/** The parent of a posix path (`''` above a relative root, `/` above a top-level absolute one). */
function parentOf(path: string): string {
  const at = path.lastIndexOf('/');
  return at < 0 ? '' : at === 0 ? '/' : path.slice(0, at);
}

/** The tsconfig of the service directory `dir`: the first of {@link TSCONFIG_NAMES} that `isFile` finds there. The ONE choice, for the Workers bundle and for the link readers. */
export function pickTsconfig(dir: string, isFile: (path: string) => boolean): string | undefined {
  for (const name of TSCONFIG_NAMES) {
    const path = resolveLink(dir, name);
    if (path !== null && isFile(path)) return path;
  }
  return undefined;
}

const compilerPaths = (tsconfig: unknown): Record<string, unknown> | undefined => {
  const options = isPlainObject(tsconfig) ? tsconfig.compilerOptions : undefined;
  const paths = isPlainObject(options) ? options.paths : undefined;
  return isPlainObject(paths) ? paths : undefined;
};

/**
 * The paths a parsed tsconfig's `compilerOptions.paths` point at, as posix paths in the space of `fromDir` (absolute, or
 * relative to a root: `''`), outside `serviceDir` (default `fromDir`: the folder the alias lives in), in order, each once.
 * A target is resolved against `baseUrl` (default `.`) relative to `fromDir`, with a trailing `*` stripped (`../packages/b/src/*`
 * -> `packages/b/src`). Dropped: `.d.ts` targets, absolute targets or `baseUrl`, a target that climbs above a relative root,
 * one inside `serviceDir` (its own sources), the root itself, non-string entries and anything that is not a tsconfig.
 * `tsconfig` is the parsed JSONC.
 */
export function tsconfigLinkTargets(tsconfig: unknown, fromDir: string, serviceDir: string = fromDir): string[] {
  const paths = compilerPaths(tsconfig);
  if (!paths) return [];
  const baseUrl = ((tsconfig as Record<string, unknown>).compilerOptions as Record<string, unknown>).baseUrl;
  const baseSpec = typeof baseUrl === 'string' && baseUrl !== '' ? baseUrl : '.';
  const base = ABSOLUTE.test(baseSpec) ? null : resolveLink(fromDir, baseSpec);
  if (base === null) return [];
  const service = resolveLink(serviceDir, '.');
  const found = new Set<string>();
  for (const targets of Object.values(paths)) {
    if (!Array.isArray(targets)) continue;
    for (const target of targets) {
      if (typeof target !== 'string' || /\.d\.[cm]?ts$/i.test(target)) continue;
      const head = target.split('*')[0] as string;
      if (head === '' || ABSOLUTE.test(head)) continue;
      const resolved = resolveLink(base, head);
      if (resolved === null || resolved === '' || resolved === '/' || (service !== null && within(resolved, service))) continue;
      found.add(resolved);
    }
  }
  return [...found];
}

/**
 * The parent tsconfig whose `paths` stand in for a tsconfig that has none: its relative `extends` (`./base.json`, `../x`,
 * `.json` optional) when that file lies inside `dir`; else null. ONE level only: a parent's own `extends` is not followed
 * (a limitation), nor an `extends` package name or a parent outside the service directory.
 */
export function tsconfigParent(tsconfig: unknown, dir: string): string | null {
  if (!isPlainObject(tsconfig)) return null;
  const own = compilerPaths(tsconfig);
  if (own && Object.keys(own).length > 0) return null;
  const spec = tsconfig.extends;
  if (typeof spec !== 'string' || !/^\.\.?[\\/]/.test(spec)) return null;
  const file = resolveLink(dir, /\.json$/i.test(spec) ? spec : `${spec}.json`);
  const origin = resolveLink(dir, '.');
  return file !== null && origin !== null && file !== origin && within(file, origin) ? file : null;
}

/**
 * {@link tsconfigLinkTargets} of the service tsconfig `child` in `serviceDir`, or of its `parent` (read from the path
 * {@link tsconfigParent} named) when the child has no `paths`. A `baseUrl` the child sets on its own is not merged into
 * the parent's paths (a limitation: the parent's own `baseUrl` applies).
 */
export function serviceTsconfigTargets(child: unknown, serviceDir: string, parent?: { file: string; config: unknown }): string[] {
  return parent ? tsconfigLinkTargets(parent.config, parentOf(parent.file), serviceDir) : tsconfigLinkTargets(child, serviceDir);
}

/**
 * The directories that may own `target` (a path from {@link tsconfigLinkTargets}), deepest first: the target itself when
 * it is not a file name (no extension), then each ancestor, stopping BEFORE `project` (the root: never an owner), before
 * any directory that holds `serviceDir`, and at the top. The owner is the first that holds a `package.json`.
 */
export function ownerCandidates(target: string, project: string, serviceDir: string): string[] {
  const last = target.slice(target.lastIndexOf('/') + 1);
  const found: string[] = [];
  let dir = /\.[A-Za-z0-9]+$/.test(last) ? parentOf(target) : target;
  while (dir !== '' && dir !== '/' && dir !== project && within(dir, project) && !within(serviceDir, dir)) {
    found.push(dir);
    dir = parentOf(dir);
  }
  return found;
}

/** A folder as a project-relative path: no leading, trailing or doubled `/`; the project root is `''`. */
export function normalizeRoot(path: string): string {
  return path.split('/').filter(Boolean).join('/');
}

/** What reading one `package.json` came to: its manifest, or why there is none to follow. */
export type ManifestRead = { manifest: Record<string, unknown> } | { problem: 'absent' | 'too-large' | 'invalid' | 'not-an-object'; detail?: string };

const encoder = new TextEncoder();

/** The byte size of `text`: `byteLength` when the caller knows it, else measured (only when the character count could reach the cap). */
const sizeOf = (text: string, byteLength?: number): number => byteLength ?? (text.length > MAX_MANIFEST_BYTES / 3 ? encoder.encode(text).byteLength : text.length);

/** What reading one tsconfig came to: its parsed JSONC, or why there is none to follow. */
export type ConfigRead = { config: unknown } | { problem: 'absent' | 'too-large' | 'invalid'; detail?: string };

/** {@link readCappedManifest}'s sibling for a tsconfig (JSONC, the same size cap): any parsed value is returned; the callers judge its shape. */
export function readCappedJsonc(text: string | undefined, byteLength?: number): ConfigRead {
  if (text === undefined) return { problem: 'absent' };
  if (sizeOf(text, byteLength) > MAX_MANIFEST_BYTES) return { problem: 'too-large' };
  try {
    return { config: jsonc(text) };
  } catch (error) {
    return { problem: 'invalid', detail: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * ONE reading of a `package.json`'s text, for both the launcher server and the page's views: `absent` when there is no
 * text, `too-large` over {@link MAX_MANIFEST_BYTES} (`byteLength`, when the caller knows it; else measured), `invalid` when
 * it is not JSON, `not-an-object` when it is JSON but not a plain object.
 */
export function readCappedManifest(text: string | undefined, byteLength?: number): ManifestRead {
  if (text === undefined) return { problem: 'absent' };
  if (sizeOf(text, byteLength) > MAX_MANIFEST_BYTES) return { problem: 'too-large' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { problem: 'invalid', detail: error instanceof Error ? error.message : String(error) };
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? { manifest: parsed as Record<string, unknown> } : { problem: 'not-an-object' };
}
