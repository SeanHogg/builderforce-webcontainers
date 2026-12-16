/**
 * Linked local packages read with their service. A service folder can depend on a sibling package
 * by path in two ways: its `package.json` (`"x": "link:../packages/x"`, `"x": "file:../packages/x"`) and
 * its tsconfig `paths` (`"@a/x": ["../packages/a/src/index.ts"]`, which a bundle resolves and so reads).
 * The install and the bundle in the runtime need those folders' files, so they must be read right after
 * the service, before an unrelated folder can use up the project's total budget.
 *
 * `expandLinkedRoots` turns the page's `first` roots into the same list with each root's linked
 * packages inserted straight after it (and theirs, transitively). Only `link:` and `file:` specs
 * that name a real directory inside the project count (no symlinked directory, no excluded or
 * git-ignored one: those neither use the cap nor are followed); tarballs are not. A `workspace:` spec counts as
 * the pnpm workspace project it names, resolved by `shared/workspaceProjectLinks.ts` over the project on disk
 * (`projectWorkspaceReader.ts`): the SAME resolution the page's views use to let the service read it, so a service
 * is never granted a directory this did not read, through the same acceptance.
 * A tsconfig `paths` target counts as the package that OWNS it (the nearest ancestor directory holding a
 * `package.json`, strictly inside the project, never the project root or the service itself), through the
 * same acceptance. Only the SERVICE's tsconfig is read, not a linked package's: the bundler applies only the
 * service's `paths`, so a linked package's own `package.json` links are followed, its tsconfig is not.
 * A manifest or tsconfig is read through the same containment as every project file and with a size cap.
 *
 * Each service adds at most the cap of linked packages and probes at most 4 x the cap of candidate directories
 * (each distinct path once per request, whether it is accepted or refused), plus 4 x the cap directories looked at
 * to find the owners of tsconfig targets (`OWNER_WALK_PROBES_PER_ROOT`: its own budget), so a pathological manifest
 * cannot widen the I/O any more than the read, and one service's links never use up another's. A list the cap or a
 * budget cuts short is REPORTED (`onWarning`), never silently trimmed.
 */
import { join } from 'node:path';
import { containedFile, readContained } from '../../shared/containedFile.js';
import {
  localLinkTargets, MAX_LINKED_PACKAGES, MAX_MANIFEST_BYTES, normalizeRoot, ownerCandidates, OWNER_WALK_PROBES_PER_ROOT, PROBES_PER_ROOT,
  readCappedJsonc, readCappedManifest, serviceTsconfigTargets, TSCONFIG_NAMES, tsconfigParent,
} from '../../shared/localLinks.js';
import { workspaceLinkResolver, type WorkspaceLinkResolver } from '../../shared/workspaceProjectLinks.js';
import { isExcludedPath, isUnlinkedDirectory } from './projectFiles.js';
import { projectWorkspaceReader } from './projectWorkspaceReader.js';
import type { ProjectIgnore } from './projectIgnore.js';

const decoder = new TextDecoder('utf-8');

export interface LinkedRootsOptions {
  /** The most roots added (default `MAX_LINKED_PACKAGES`). */
  maxExtra?: number;
  /** Directory names never read (default: the built-in exclusions). */
  excluded?: ReadonlySet<string>;
  /** The project's `.gitignore` rules: an ignored target is neither added nor followed. */
  ignore?: ProjectIgnore;
  /** A manifest or tsconfig that exists but cannot be used, a tsconfig alias with no owning package, a list cut short by the cap or a budget: reported, never swallowed. */
  onWarning?(message: string): void;
}

/** What one request has tried: every distinct path probed (accepted or refused), and the probes left (acceptance, and owner lookups). */
interface Probes {
  tried: Set<string>;
  left: number;
  walkLeft: number;
  /** The request's one `workspace:` resolver (project root at `/`). */
  workspace: WorkspaceLinkResolver;
}

/** A project-relative path of `name` in folder `rel`. */
const at = (rel: string, name: string): string => (rel ? `${rel}/${name}` : name);

/**
 * The text of the project-relative file `file`: undefined when there is none (silent: a FIFO or a device is none either),
 * null when it exists but cannot be used (reported, `consequence` says what is then not read).
 */
async function readText(root: string, file: string, consequence: string, warn: (message: string) => void): Promise<{ text: string; bytes: number } | null | undefined> {
  const absolute = join(root, ...file.split('/').filter(Boolean));
  const found = await containedFile(root, absolute);
  if (found === null) return undefined;
  if (found === 'outside' || found === 'directory') {
    warn(`${file} is not a file inside the project; ${consequence}.`);
    return null;
  }
  if (found.size > MAX_MANIFEST_BYTES) {
    warn(`${file} is larger than ${MAX_MANIFEST_BYTES} bytes; ${consequence}.`);
    return null;
  }
  const bytes = await readContained(root, absolute, found, MAX_MANIFEST_BYTES);
  if (!bytes) {
    warn(`${file} could not be read (access was refused, or it changed while being read); ${consequence}.`);
    return null;
  }
  return { text: decoder.decode(bytes), bytes: bytes.byteLength };
}

/** The parsed `package.json` of folder `rel`; null when there is none (silent) or it cannot be used (reported). */
async function readManifest(root: string, rel: string, warn: (message: string) => void): Promise<Record<string, unknown> | null> {
  const file = at(rel, 'package.json');
  const consequence = 'its linked packages are not read';
  const read = await readText(root, file, consequence, warn);
  if (!read) return null;
  const parsed = readCappedManifest(read.text, read.bytes);
  if ('manifest' in parsed) return parsed.manifest;
  if (parsed.problem === 'invalid') warn(`${file} is not valid JSON (${parsed.detail}); ${consequence}.`);
  else if (parsed.problem === 'too-large') warn(`${file} is larger than ${MAX_MANIFEST_BYTES} bytes; ${consequence}.`);
  return null;
}

/** The parsed tsconfig `file`: undefined when there is none (silent), null when it cannot be used (reported). */
async function readTsconfigFile(root: string, file: string, warn: (message: string) => void): Promise<{ config: unknown } | null | undefined> {
  const consequence = 'its tsconfig paths are not read';
  const read = await readText(root, file, consequence, warn);
  if (!read) return read;
  const parsed = readCappedJsonc(read.text, read.bytes);
  if ('config' in parsed) return parsed;
  warn(`${file} is not valid JSON (${parsed.detail ?? parsed.problem}); ${consequence}.`);
  return null;
}

/**
 * The paths (project-relative, outside the service) the service `rel`'s tsconfig `paths` point at: `tsconfig.json`, else
 * `jsconfig.json`; its relative `extends` inside the service directory stands in when it has no `paths` of its own (one level).
 */
async function tsconfigTargets(root: string, rel: string, warn: (message: string) => void): Promise<string[]> {
  for (const name of TSCONFIG_NAMES) {
    const child = await readTsconfigFile(root, at(rel, name), warn);
    if (child === undefined) continue; // absent: the next name
    if (child === null) return [];
    const parentFile = tsconfigParent(child.config, rel);
    const parent = parentFile ? await readTsconfigFile(root, parentFile, warn) : undefined;
    if (parent === null) return [];
    return serviceTsconfigTargets(child.config, rel, parent && parentFile ? { file: parentFile, config: parent.config } : undefined);
  }
  return [];
}

/** Whether folder `dir` holds a `package.json` inside the project. */
async function holdsManifest(root: string, dir: string): Promise<boolean> {
  const found = await containedFile(root, join(root, ...dir.split('/'), 'package.json'));
  return found !== null && found !== 'outside' && found !== 'directory';
}

/**
 * The package owning the tsconfig target `target` of service `service`: the nearest ancestor holding a `package.json`
 * (null: none), or 'budget' when the owner lookups are spent. Each distinct directory is looked at once per service
 * (`resolved` caches the owner of every directory the walk passed).
 */
async function ownerOf(root: string, service: string, target: string, probes: Probes, resolved: Map<string, string | null>): Promise<string | null | 'budget'> {
  const passed: string[] = [];
  let owner: string | null = null;
  for (const dir of ownerCandidates(target, '', service)) {
    if (resolved.has(dir)) {
      owner = resolved.get(dir) ?? null;
      break;
    }
    if (probes.walkLeft <= 0) return 'budget';
    probes.walkLeft--;
    passed.push(dir);
    if (await holdsManifest(root, dir)) {
      owner = dir;
      break;
    }
  }
  for (const dir of passed) resolved.set(dir, owner);
  return owner;
}

/**
 * The usable link targets (project-relative directories) of folder `rel`, in order: its `package.json` links, then (for a
 * `service` only) the packages owning its tsconfig `paths` targets.
 */
async function linksOf(root: string, rel: string, options: LinkedRootsOptions, probes: Probes, room: number, service: boolean): Promise<string[]> {
  const warn = options.onWarning ?? (() => undefined);
  const links: string[] = [];
  let truncated = false;
  // One candidate directory: false when the cap or the probe budget is spent (nothing further is probed).
  const consider = async (path: string): Promise<boolean> => {
    if (path === '' || probes.tried.has(path)) return true;
    if (links.length >= room || probes.left <= 0) {
      truncated = true;
      return false;
    }
    probes.tried.add(path);
    probes.left--;
    await options.ignore?.ensureLoaded(path);
    if (isExcludedPath(path, options.excluded, options.ignore, true)) return true;
    if (!(await isUnlinkedDirectory(root, join(root, ...path.split('/'))))) return true; // missing, a file, or a symlinked directory
    links.push(path);
    return true;
  };
  const manifest = await readManifest(root, rel, warn);
  if (manifest) {
    // `localLinkTargets` drops absolute paths, tarballs and `..` escapes; the project root itself is never a target.
    // Then the workspace projects its `workspace:` specs name (reader space: the project root is `/`).
    const workspaceLinks = probes.workspace(`/${rel}`).map((dir) => dir.replace(/^\/+/, ''));
    for (const path of [...localLinkTargets(manifest, rel), ...workspaceLinks]) if (!(await consider(path))) break;
  }
  if (service && rel !== '' && !truncated) {
    const resolved = new Map<string, string | null>();
    const orphans: string[] = [];
    for (const target of await tsconfigTargets(root, rel, warn)) {
      const owner = await ownerOf(root, rel, target, probes, resolved);
      if (owner === 'budget') truncated = true;
      else if (owner === null) orphans.push(target);
      else if (!(await consider(owner))) break;
      if (truncated) break;
    }
    if (orphans.length > 0) warn(`${at(rel, 'tsconfig.json')} paths point at ${orphans.length} location(s) with no owning package.json (first: ${orphans[0]}); they are not read with ${rel}.`);
  }
  if (truncated) warn(`${rel || 'the project'}: its linked packages were cut short at ${room} (cap ${MAX_LINKED_PACKAGES} per request, ${PROBES_PER_ROOT * MAX_LINKED_PACKAGES} directories probed and ${OWNER_WALK_PROBES_PER_ROOT * MAX_LINKED_PACKAGES} owner lookups); the rest are not read with it.`);
  return links;
}

/**
 * `first` with each root followed by the local packages it links (transitively, cycle-safe, each
 * once, at most `options.maxExtra` added). `root` is the project's real path. A `''` root (the project
 * itself) is expanded like any other when this is called directly; the page never sends one
 * (`parseFirstRoots` drops it), since the whole project is read right after the `first` roots anyway.
 */
export async function expandLinkedRoots(root: string, first: readonly string[], options: LinkedRootsOptions = {}): Promise<string[]> {
  const maxExtra = options.maxExtra ?? MAX_LINKED_PACKAGES;
  const result: string[] = [];
  // Every path probed once per request (a package an earlier service linked is already in `result`); the cap and the
  // probe budgets are each service's own, so the links of one service never use up another's.
  const tried = new Set<string>();
  const workspace = workspaceLinkResolver(projectWorkspaceReader(root), options.onWarning);
  for (const raw of first) {
    const service = normalizeRoot(raw);
    if (service && !tried.has(service)) {
      tried.add(service);
      result.push(service);
    }
    const probes: Probes = { tried, left: PROBES_PER_ROOT * maxExtra, walkLeft: OWNER_WALK_PROBES_PER_ROOT * maxExtra, workspace };
    let extra = 0;
    // The service's own links (package.json and tsconfig), then each linked package's package.json links, breadth-first.
    const queue = [service];
    for (let i = 0; i < queue.length; i++) {
      if (extra >= maxExtra) {
        // The cap is reached with linked packages still to follow: if one of them links anything (`linksOf` with no room
        // then finds itself cut short), that link is dropped, and it is reported, never silently trimmed.
        let dropped: string | undefined;
        for (let j = i; j < queue.length && dropped === undefined; j++) {
          const next = queue[j] as string;
          await linksOf(root, next, { ...options, onWarning: (message) => void (/cut short/.test(message) && (dropped = next)) }, probes, 0, false);
        }
        if (dropped !== undefined) options.onWarning?.(`${service || 'the project'}: its linked packages were cut short at ${maxExtra} (cap ${MAX_LINKED_PACKAGES} per service); what ${dropped} links (and any later linked package) is not read with it.`);
        break;
      }
      for (const link of await linksOf(root, queue[i] as string, options, probes, maxExtra - extra, i === 0)) {
        extra++;
        result.push(link);
        queue.push(link);
      }
    }
  }
  return result;
}
