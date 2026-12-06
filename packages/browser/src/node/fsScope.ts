/**
 * Control 8 (make.md › PRD 31 §4 W10): what a process of an application may see
 * and change of the page's file system. The page's file system is the one
 * authority; each process holds a mirror, started from a snapshot and kept in
 * step by `fs` broadcasts (fsSync.ts, viewSupply.ts). For an application process
 * both are scoped here, and its journal is judged here before the page applies it.
 *
 * An application process's view, rooted at its service's directory (the `cwd`
 * its identity was given at spawn — `ServiceSpec.root`):
 *
 * - its service directory: read and write — except what is read-only below,
 *   and except a directory inside it that another service (of any application)
 *   is rooted at, which it may not write (nor, for another application's, read);
 * - the local packages its manifest links (`link:` / `file:`, linkedPackages.ts):
 *   read-only — an install reads each one's `package.json` and files. A linked
 *   directory that is (or contains) the service directory, or that is, contains
 *   or lies inside another service's known directory (of ANY application, its own
 *   siblings included), is refused; and
 *   through a linked directory no path inside another service's directory and
 *   no secret file (env files, `.npmrc`: linkedAccess.ts) is ever visible. The linked set is decided
 *   when the view is created and frozen: a link added while an application runs
 *   takes effect when it is restarted (`release`);
 * - shared dependencies at the workspace root — `node_modules`, the package
 *   manifest and lockfiles (`SHARED_DEPENDENCIES`), `tsconfig*.json`
 *   (`SHARED_NAME_PATTERNS`) — read-only, even to a service rooted at the
 *   workspace, so no application can plant code another one loads;
 * - platform paths (`/.bfwc/**`, at the file-system root and the workspace
 *   root) — read-only, except a state directory inside one that the platform granted
 *   to ONE service (`grantState`: a Worker's KV/R2/Durable Object data), which that
 *   service's own processes read and write and no other process sees;
 * - the directories above those, as directories (their names only);
 * - nothing else. Deliberately NOT shared: `.npmrc` (it carries registry
 *   tokens) and `.env*` at the workspace root (confidentiality is the point).
 *
 * Service directories are known from the launch spec (`declare`, before any process
 * spawns, per declaring handle: declaring again replaces) and from every spawn, and once
 * known are kept when their application stops (they are still another application's);
 * only the last declaring handle's `forget` (its runtime disposed) drops them. The workspace
 * itself (a service without a `root`) is never a directory links are protected from. A process that already
 * started keeps what its snapshot held until its view is rebuilt (`revision`).
 *
 * Every op of an application's journal is validated first (exactly the
 * journal's kinds, a string path, string or byte content): anything else is
 * refused `fs.invalid_op`. A write into a read-only path, or a remove of a
 * directory holding one, is refused `fs.protected_path`; one outside the service
 * directory (or into another service's) `fs.outside_app`. A `mkdir` of a
 * directory above the service directory is a no-op: never applied, never
 * broadcast. Processes with the `workspace` identity are not scoped.
 */
import { acceptLinked, acceptsLinked, hiddenThroughLink, isNpmrcName, type LinkedPolicy } from './linkedAccess.js';
import { ALLOW, deny, dirname, basename, isInsideDir, join, normalizePath, type ShieldDecision, type VfsOp } from '@seanhogg/builderforce-webcontainers-core';
import { SHARED_DEPENDENCIES, SHARED_NAME_PATTERNS } from '../shared/sharedRoot.js';

/** The workspace root's shared entries (shared/sharedRoot.ts, the one list the launcher's project read uses too). */
export { SHARED_DEPENDENCIES, SHARED_NAME_PATTERNS };

export interface FsScopeOptions {
  /** The project's directory in the process host's file system (`ProcessHostOptions.cwd`). */
  workspaceRoot: string;
  /** Platform paths, read-only to every application (absolute). Default `/.bfwc` and `<workspaceRoot>/.bfwc`. */
  protectedPaths?: readonly string[];
  /** Shared dependencies, read-only to applications, relative to the workspace root. Default `SHARED_DEPENDENCIES`. */
  sharedPaths?: readonly string[];
  /** Names of files in the workspace root shared read-only. Default `SHARED_NAME_PATTERNS`. */
  sharedNamePatterns?: readonly RegExp[];
}

/** What the page does with one op of an application's journal: apply it, refuse it, or drop it as changing nothing. */
export type OpVerdict = ShieldDecision | 'noop';

/** One application service's view of the file system. */
export interface FsView {
  readonly applicationId: string;
  /** The service directory. */
  readonly root: string;
  /** Bumped when what the view may see changed (another application's directory inside it became known). */
  readonly revision: number;
  /** Whether the process may see `path` (in its snapshot, in the page's broadcasts). */
  visible(path: string): boolean;
  /** Whether the page applies this op (already `isJournalOp`) from the process's journal. */
  judge(op: VfsOp): OpVerdict;
}

/** Exactly the journal's op kinds, with a string path and (for a write or an append) string or byte content. */
export function isJournalOp(op: unknown): op is VfsOp {
  if (typeof op !== 'object' || op === null) return false;
  const { op: kind, path, content } = op as { op?: unknown; path?: unknown; content?: unknown };
  if (typeof path !== 'string' || path === '') return false;
  if (kind === 'write' || kind === 'append') return typeof content === 'string' || content instanceof Uint8Array;
  return kind === 'remove' || kind === 'mkdir';
}

/** What a refused journal op may report (its kind and path, never its content). */
export function opEvidence(op: unknown): Record<string, string> {
  if (typeof op !== 'object' || op === null) return { op: typeof op };
  const { op: kind, path } = op as { op?: unknown; path?: unknown };
  return { op: typeof kind === 'string' ? kind : typeof kind, path: typeof path === 'string' ? path : typeof path };
}

/** The memo key of a view's foreign directories. */
/** Memo and map keys are JSON tuples, so no application id or path (a newline included) can make two keys collide. */
const keyOf = (...parts: string[]) => JSON.stringify(parts);
const foreignKeyOf = (applicationId: string, root: string) => keyOf('foreign', applicationId, root);

/** `inner` lies strictly inside `outer`. */
const strictlyInside = (inner: string, outer: string) => inner !== outer && isInsideDir(inner, outer);

/** A service directory known to belong to an application. */
interface Known {
  applicationId: string;
  root: string;
}

/** One application's directories: per declaring handle, and the ones a spawn showed. */
interface AppRoots {
  owners: Map<object, Set<string>>;
  spawned: Set<string>;
}

/** The owner of a `declare` that names none (one declaring party per application). */
const SOLE_OWNER = Object.freeze({});

interface MutableView extends FsView {
  revision: number;
  /** The accepted linked directories (read-only, frozen at creation). */
  readonly linked: readonly string[];
}

export class FsScopes {
  private readonly workspace: string;
  private readonly protectedPaths: readonly string[];
  private readonly sharedPaths: readonly string[];
  private readonly sharedNames: readonly RegExp[];
  private readonly views = new Map<string, MutableView>();
  /**
   * The service directories known, per application: what each declaring handle (`declare`'s owner) said, plus what spawned. A stop or
   * restart (`release`) never touches them (a stopped application's directory is still its own); only the last owner's `forget` does.
   */
  private readonly apps = new Map<string, AppRoots>();
  /** The flat (application, directory) list, rebuilt when a directory is learned or forgotten. */
  private entriesCache: readonly Known[] | undefined;
  /** Derived root lists, cleared with it. */
  private readonly memo = new Map<string, readonly string[]>();
  /** Per (application, service): the state directories inside a platform path its own processes may write. */
  private readonly stateDirs = new Map<string, string[]>();
  /** Per shared view: the view each service holds (`forService`), made once. */
  private readonly serviceViews = new WeakMap<FsView, Map<string, FsView>>();

  constructor(options: FsScopeOptions) {
    this.workspace = normalizePath(options.workspaceRoot);
    this.protectedPaths = [...new Set((options.protectedPaths ?? ['/.bfwc', join(this.workspace, '.bfwc')]).map(normalizePath))];
    this.sharedPaths = (options.sharedPaths ?? SHARED_DEPENDENCIES).map((path) => join(this.workspace, path));
    this.sharedNames = options.sharedNamePatterns ?? SHARED_NAME_PATTERNS;
  }

  /**
   * The view of a process of `applicationId` whose service directory is `root`, plus the local packages its
   * manifest links (`linked`, asked for only when the view is created, given the policy's per-directory test so a
   * refused directory is never walked; then frozen; read-only; see the header).
   */
  view(applicationId: string, root: string, linked: (accepts: (dir: string) => boolean) => readonly string[] = () => []): FsView {
    const at = normalizePath(root);
    const key = keyOf(applicationId, at);
    let view = this.views.get(key);
    if (view) return view;
    this.learn(applicationId, at);
    const policy: LinkedPolicy = { workspace: this.workspace, root: at, foreignRoots: this.foreignRoots(foreignKeyOf(applicationId, at), applicationId, at) };
    view = this.create(applicationId, at, acceptLinked(policy, linked((dir) => acceptsLinked(policy, normalizePath(dir))).map(normalizePath)));
    this.views.set(key, view);
    return view;
  }

  /**
   * Service directories of `applicationId` that will spawn (the launch spec's `root`s), known before any process
   * is, so what a view refuses of them never depends on spawn order. `owner` is the declaring handle: declaring again
   * REPLACES what that owner said (a service dropped from its spec stops counting), and two handles that share an
   * application id each keep their own.
   */
  declare(applicationId: string, roots: readonly string[], owner: object = SOLE_OWNER): void {
    const app = this.appOf(applicationId);
    const before = this.held(app);
    app.owners.set(owner, new Set(roots.map(normalizePath)));
    this.refresh(applicationId, before, this.held(app));
  }

  /** An application ended: its views go, so a restart recomputes what its manifests link. Its directories stay known: they are still another application's. */
  release(applicationId: string): void {
    for (const [key, view] of this.views) if (view.applicationId === applicationId) this.views.delete(key);
  }

  /**
   * `owner` is gone for good (its runtime was disposed, a changed spec has a new id): what it declared no longer counts. Directories
   * another owner of the same application declared stay; with no owner left the application's views and spawned directories go too.
   * Safe because a successor declares its directories before any of its processes spawn. A stop or restart is NOT this: those only `release`.
   */
  forget(applicationId: string, owner: object = SOLE_OWNER): void {
    const app = this.apps.get(applicationId);
    if (!app) return;
    const before = this.held(app);
    app.owners.delete(owner);
    if (app.owners.size === 0) {
      app.spawned.clear();
      this.release(applicationId);
      this.apps.delete(applicationId);
    }
    this.refresh(applicationId, before, app.owners.size === 0 ? new Set() : this.held(app));
  }

  private appOf(applicationId: string): AppRoots {
    let app = this.apps.get(applicationId);
    if (!app) this.apps.set(applicationId, (app = { owners: new Map(), spawned: new Set() }));
    return app;
  }

  private held(app: AppRoots): Set<string> {
    return new Set([...app.spawned, ...[...app.owners.values()].flatMap((roots) => [...roots])]);
  }

  /** A process spawned in `root`: remembered with its application's directories. */
  private learn(applicationId: string, root: string): void {
    const app = this.appOf(applicationId);
    const before = this.held(app);
    app.spawned.add(root);
    this.refresh(applicationId, before, this.held(app));
  }

  /** The application's directories went from `before` to `after`: caches drop, and the views a NEW directory narrows are rebuilt (one gone only widens: stale views stay safe). */
  private refresh(applicationId: string, before: ReadonlySet<string>, after: ReadonlySet<string>): void {
    const added = [...after].filter((root) => !before.has(root));
    if (added.length === 0 && before.size === after.size) return;
    this.entriesCache = undefined;
    this.memo.clear();
    // A view rooted above a new directory no longer sees it; one whose linked directory holds it (or lies inside it) no longer reads it.
    for (const root of added) {
      for (const other of this.views.values()) {
        if (other.root === root) continue;
        if (strictlyInside(root, other.root) || other.linked.some((dir) => isInsideDir(root, dir) || isInsideDir(dir, root))) other.revision++;
      }
    }
  }

  private entries(): readonly Known[] {
    return (this.entriesCache ??= [...this.apps].flatMap(([applicationId, app]) => [...this.held(app)].map((root) => ({ applicationId, root }))));
  }

  /**
   * Every known service directory but `root` itself, of any application, under the memo `key` (cached until one is learned or forgotten).
   * Except the workspace when it is a directory of the view's OWN application (a service without a `root` is declared there): that service
   * already sees the whole project, so links need no protection from it. Another application's workspace-rooted service stays foreign,
   * which refuses every link into the project.
   */
  private foreignRoots(key: string, applicationId: string, root: string): readonly string[] {
    return this.cached(key, () =>
      [...new Set(this.entries().filter((entry) => !(entry.root === this.workspace && entry.applicationId === applicationId)).map((entry) => entry.root))].filter((other) => other !== root));
  }

  private cached(key: string, compute: () => string[]): readonly string[] {
    let value = this.memo.get(key);
    if (!value) this.memo.set(key, (value = compute()));
    return value;
  }

  /**
   * Let the processes of ONE service write `dir`, a directory inside a platform path (where the platform keeps that service's
   * state). Only the platform calls this, never a process; a directory outside every platform path is refused, so a grant can
   * never widen what a service writes in the project.
   */
  grantState(applicationId: string, serviceId: string, dir: string): void {
    const at = normalizePath(dir);
    if (!this.protectedPaths.some((held) => strictlyInside(at, held))) throw new TypeError(`${at} is not inside a platform path; a service's state directory is.`);
    const key = keyOf(applicationId, serviceId);
    const granted = this.stateDirs.get(key) ?? [];
    if (granted.includes(at)) return;
    this.stateDirs.set(key, [...granted, at]);
    for (const view of this.views.values()) view.revision++; // a view made before the grant no longer shows that directory
  }

  /**
   * `view` as the processes of `serviceId` hold it: the same view (services sharing a directory share it), plus writes into
   * that service's own state directories. A service with none granted gets `view` itself. The same (view, service) always
   * gets the same object, so its processes share one supply (warm spare, mirror) as they would the shared view.
   */
  forService(view: FsView, serviceId: string): FsView {
    const key = keyOf(view.applicationId, serviceId);
    if (!this.stateDirs.has(key)) return view;
    const held = this.serviceViews.get(view) ?? new Map<string, FsView>();
    this.serviceViews.set(view, held);
    const known = held.get(serviceId);
    if (known) return known;
    const scopes = this;
    // Read at each call: a directory granted later (a Worker's state after its home) counts without a new object.
    const granted = () => scopes.stateDirs.get(key) ?? [];
    const own: FsView = {
      applicationId: view.applicationId,
      root: view.root,
      get revision() { return view.revision; },
      // Its own state (and the directories above it, as directories); everything else as the shared view has it.
      visible: (path) => granted().some((dir) => isInsideDir(path, dir) || isInsideDir(dir, path)) || view.visible(path),
      judge(op) {
        const path = normalizePath(op.path);
        // Inside its own state directory (never the directory itself, which the platform made and keeps).
        if (!scopes.isSecret(path) && granted().some((dir) => strictlyInside(path, dir))) return ALLOW;
        return view.judge(op);
      },
    };
    held.set(serviceId, own);
    return own;
  }

  /** Inside a state directory granted to some service. */
  private isServiceState(path: string): boolean {
    for (const dirs of this.stateDirs.values()) if (dirs.some((dir) => isInsideDir(path, dir))) return true;
    return false;
  }

  private isReadOnly(path: string): boolean {
    return this.protectedPaths.some((dir) => isInsideDir(path, dir)) || this.isShared(path);
  }

  /** The workspace `.npmrc` (registry tokens): invisible and unwritable to every application view. */
  private isSecret(path: string): boolean {
    return dirname(path) === this.workspace && isNpmrcName(basename(path));
  }

  private isShared(path: string): boolean {
    if (this.sharedPaths.some((dir) => isInsideDir(path, dir))) return true;
    return dirname(path) === this.workspace && path !== this.workspace && this.sharedNames.some((pattern) => pattern.test(basename(path)));
  }

  /** Known service directories strictly inside `root` (of other applications only, when `foreignOnly`). */
  private nestedRoots(key: string, applicationId: string, root: string, foreignOnly: boolean): readonly string[] {
    return this.cached(key, () =>
      this.entries().filter((entry) => !(foreignOnly && entry.applicationId === applicationId) && strictlyInside(entry.root, root)).map((entry) => entry.root));
  }

  private create(applicationId: string, root: string, linked: readonly string[]): MutableView {
    // Linked packages are only readable: `judge` still refuses a write outside `root` (`fs.outside_app`).
    const readable = [root, ...linked, ...this.protectedPaths, ...this.sharedPaths];
    const scopes = this;
    // Memo keys, built once per view, not per call.
    const foreignKey = foreignKeyOf(applicationId, root);
    const nestedForeignKey = keyOf('nested-foreign', applicationId, root);
    const nestedAllKey = keyOf('nested-all', root);
    return {
      applicationId,
      root,
      linked,
      revision: 0,
      visible(path) {
        if (scopes.isSecret(path)) return false; // even to a service rooted at the workspace
        // Through a linked directory (not the service's own): never another application's files, never a secret file.
        if (hiddenThroughLink(path, root, linked, scopes.foreignRoots(foreignKey, applicationId, root))) return false;
        if (scopes.nestedRoots(nestedForeignKey, applicationId, root, true).some((dir) => isInsideDir(path, dir))) return false;
        // A service's state directory is its own: this shared view shows none (`forService` adds the service's own back).
        if (scopes.isServiceState(path)) return false;
        return readable.some((dir) => isInsideDir(path, dir) || isInsideDir(dir, path)) || scopes.isShared(path);
      },
      judge(op) {
        const path = normalizePath(op.path);
        if (scopes.isReadOnly(path) || scopes.isSecret(path)) return deny('fs.protected_path');
        // Making a directory above its own explicit changes nothing anyone reads: dropped.
        if (op.op === 'mkdir' && strictlyInside(root, path)) return 'noop';
        if (op.op === 'remove') {
          const held = [...scopes.protectedPaths, ...scopes.sharedPaths];
          if (held.some((dir) => isInsideDir(dir, path)) || (path === scopes.workspace || isInsideDir(scopes.workspace, path))) return deny('fs.protected_path');
        }
        // Another service's directory: never written into, never removed with a directory above it.
        const nested = scopes.nestedRoots(nestedAllKey, applicationId, root, false);
        if (nested.some((dir) => isInsideDir(path, dir) || (op.op === 'remove' && isInsideDir(dir, path)))) return deny('fs.outside_app');
        return isInsideDir(path, root) ? ALLOW : deny('fs.outside_app');
      },
    };
  }
}
