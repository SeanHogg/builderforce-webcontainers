/**
 * The local packages a service links: its manifest's (`"x": "link:../packages/x"`, `"x": "file:../packages/x"`, and in a
 * pnpm workspace `"x": "workspace:*"`, resolved to that project's directory by shared/workspaceProjectLinks.ts, as the launcher server does) and
 * the packages its tsconfig `paths` point into (`"@a/x": ["../packages/a/src/index.ts"]`, which the Workers bundle
 * resolves and so reads: a target belongs to the nearest ancestor directory holding a `package.json`, strictly inside
 * the workspace, never the workspace or the service directory itself). An install or a bundle in the service's directory
 * reads each one's `package.json` and files, so its application view (fsScope.ts) lets the process READ those
 * directories (never write them). Followed transitively through `package.json` links (a linked package can link
 * another), cycle-safe, capped. Only the SERVICE's tsconfig is read: a linked package's tsconfig is not followed
 * (the bundler applies only the service's `paths`).
 *
 * A target counts only when it is a DIRECTORY strictly inside the workspace holding a `package.json`,
 * and `accepts` (the view's policy, `linkedAccess.ts`) admits it: never a single file (`file:../.env`),
 * a directory that is not a package, the workspace itself, another service's directory, or any path in
 * a workspace rooted at `/`. The policy is applied to each target BEFORE it is queued or walked, so a
 * refused target neither counts toward the cap nor has its manifest read. The spec reading is
 * `shared/localLinks.ts`, the same the launcher server uses to read the packages with their service.
 * A list the cap or a budget cuts short is reported through `onWarning`, never silently trimmed.
 */
import { isInsideDir, join, normalizePath, type WorkspaceReader } from '@seanhogg/builderforce-webcontainers-core';
import { workspaceLinkResolver } from '../shared/workspaceProjectLinks.js';
import {
  localLinkTargets, MAX_LINKED_PACKAGES, ownerCandidates, OWNER_WALK_PROBES_PER_ROOT, PROBES_PER_ROOT, pickTsconfig, readCappedJsonc, readCappedManifest,
  serviceTsconfigTargets, tsconfigParent,
} from '../shared/localLinks.js';

/** The slice of the file system this reads (`entries`: to list a pnpm workspace's projects). */
export interface ManifestReader extends WorkspaceReader {
  isDirectory(path: string): boolean;
}

/** The parsed `package.json` of `dir`; undefined when absent, over the size cap or not valid JSON (the install reports that; the view grants nothing extra). */
function readManifest(fs: ManifestReader, dir: string): Record<string, unknown> | undefined {
  const read = readCappedManifest(fs.readText(join(dir, 'package.json')));
  return 'manifest' in read ? read.manifest : undefined;
}

/** The parsed tsconfig `file`; undefined when absent, over the size cap or not valid JSON. */
function readTsconfig(fs: ManifestReader, file: string): { config: unknown } | undefined {
  const read = readCappedJsonc(fs.readText(file));
  return 'config' in read ? read : undefined;
}

/** The paths the service `root`'s tsconfig points at outside it (`tsconfig.json`, else `jsconfig.json`; a relative `extends` inside `root` stands in when it has no `paths`). */
function tsconfigTargets(fs: ManifestReader, root: string): string[] {
  const file = pickTsconfig(root, (path) => fs.isFile(path));
  const child = file ? readTsconfig(fs, file) : undefined;
  if (!child) return [];
  const parentFile = tsconfigParent(child.config, root);
  const parent = parentFile ? readTsconfig(fs, parentFile) : undefined;
  return serviceTsconfigTargets(child.config, root, parent && parentFile ? { file: parentFile, config: parent.config } : undefined);
}

/**
 * Every directory the service rooted at `root` links, transitively (not `root` itself), that `accepts`.
 * `onWarning` hears of a tsconfig alias with no owning package and of a list the cap or a probe budget cut short.
 */
export function linkedPackageDirs(fs: ManifestReader, root: string, workspace: string, accepts: (dir: string) => boolean = () => true, onWarning: (message: string) => void = () => undefined): string[] {
  const home = normalizePath(workspace);
  if (home === '/') return [];
  const base = normalizePath(root);
  const seen = new Set<string>([base]);
  const queue = [base];
  const found: string[] = [];
  let probes = PROBES_PER_ROOT * MAX_LINKED_PACKAGES; // distinct candidates examined, accepted or refused: the same budget the launcher server spends
  let walks = OWNER_WALK_PROBES_PER_ROOT * MAX_LINKED_PACKAGES; // directories looked at to find the owner of a tsconfig target: a budget of its own
  let truncated = false;
  const workspaceLinks = workspaceLinkResolver(fs, onWarning);
  /** One candidate directory: false when the cap or the probe budget is spent (nothing further is probed). */
  const consider = (target: string): boolean => {
    if (seen.has(target)) return true;
    if (found.length >= MAX_LINKED_PACKAGES || probes <= 0) {
      truncated = true;
      return false;
    }
    seen.add(target);
    probes--;
    if (target === home || !isInsideDir(target, home) || !accepts(target)) return true;
    if (!fs.isDirectory(target) || !fs.isFile(join(target, 'package.json'))) return true;
    found.push(target);
    queue.push(target);
    return true;
  };
  for (let i = 0; i < queue.length && !truncated; i++) {
    const manifest = readManifest(fs, queue[i]!);
    // Its `link:`/`file:` targets, then the pnpm workspace projects its `workspace:` specs name (workspaceProjectLinks.ts).
    if (manifest) for (const target of [...localLinkTargets(manifest, queue[i]!), ...workspaceLinks(queue[i]!)]) if (!consider(target)) break;
    if (i !== 0 || truncated) continue; // the tsconfig is the service's own: a linked package's is not followed
    const resolved = new Map<string, string | null>();
    const orphans: string[] = [];
    for (const target of tsconfigTargets(fs, base)) {
      let owner: string | null = null;
      let spent = false;
      const passed: string[] = [];
      for (const dir of ownerCandidates(target, home, base)) {
        if (resolved.has(dir)) {
          owner = resolved.get(dir) ?? null;
          break;
        }
        if (walks <= 0) {
          spent = true;
          break;
        }
        walks--;
        passed.push(dir);
        if (fs.isFile(join(dir, 'package.json'))) {
          owner = dir;
          break;
        }
      }
      if (spent) {
        truncated = true;
        break;
      }
      for (const dir of passed) resolved.set(dir, owner);
      if (owner === null) orphans.push(target);
      else if (!consider(owner)) break;
    }
    if (orphans.length > 0) onWarning(`${join(base, 'tsconfig.json')} paths point at ${orphans.length} location(s) with no owning package.json (first: ${orphans[0]}); they are not readable from ${base}.`);
  }
  if (truncated) onWarning(`${base}: its linked packages were cut short (cap ${MAX_LINKED_PACKAGES}, ${PROBES_PER_ROOT * MAX_LINKED_PACKAGES} candidates, ${OWNER_WALK_PROBES_PER_ROOT * MAX_LINKED_PACKAGES} owner lookups); the rest are not readable from it.`);
  return found;
}
