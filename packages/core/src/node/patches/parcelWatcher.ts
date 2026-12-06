/**
 * `@parcel/watcher` under this runtime.
 *
 * The package is a thin wrapper over a native addon (`@parcel/watcher-<platform>-<arch>`), and its main entry throws when no
 * addon loads. There are no native addons here, so the package is REPLACED (modulePatches.ts): its entry is never run, no
 * addon is looked up, and its four functions are answered over the runtime's own `fs`:
 *
 * - `subscribe(dir, fn, opts)` / `unsubscribe(dir, fn, opts)`: a recursive `fs.watch` of `dir`; changes are coalesced per path
 *   and delivered as `fn(null, [{ type: 'create' | 'update' | 'delete', path }])` with absolute paths.
 * - `writeSnapshot(dir, file, opts)` / `getEventsSince(dir, file, opts)`: the tree's paths and modification times, written as
 *   JSON, and the difference between that and the tree now.
 *
 * `opts.ignore` takes what the package takes: a path (it and everything under it), a glob, or a RegExp. `opts.backend` is ignored.
 */
import { globToRegExp } from '../../glob.js';
import type { ModuleReplacement } from '../modulePatches.js';

export interface WatcherEvent {
  type: 'create' | 'update' | 'delete';
  path: string;
}

type SubscribeCallback = (error: Error | null, events: WatcherEvent[]) => void;

interface WatcherOptions {
  ignore?: ReadonlyArray<string | RegExp>;
}

/** The part of the runtime's `fs` and `path` this is written over. */
interface FsSurface {
  watch(path: string, options: { recursive: boolean }, listener: (event: 'rename' | 'change', relative: string) => void): { close(): void };
  existsSync(path: string): boolean;
  statSync(path: string): { mtimeMs: number; isDirectory(): boolean };
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: 'utf8'): string;
  writeFileSync(path: string, data: string): void;
}

interface PathSurface {
  resolve(...parts: string[]): string;
  join(...parts: string[]): string;
}

/** How long changes are gathered before one delivery, as the native watcher batches a burst of writes. */
const BATCH_MS = 20;

const isGlob = (pattern: string) => /[*?[\]{}!]/.test(pattern);

function ignoreMatcher(path: PathSurface, dir: string, options: WatcherOptions | undefined): (target: string) => boolean {
  const tests = (options?.ignore ?? []).map((pattern): ((target: string) => boolean) => {
    if (pattern instanceof RegExp) return (target) => pattern.test(target);
    if (isGlob(pattern)) {
      const absolute = globToRegExp(pattern.startsWith('/') ? pattern : path.join(dir, pattern));
      const relative = globToRegExp(pattern);
      return (target) => absolute.test(target) || relative.test(target.slice(dir.length + 1));
    }
    const root = path.resolve(dir, pattern);
    return (target) => target === root || target.startsWith(`${root}/`);
  });
  return (target) => tests.some((test) => test(target));
}

/** Every path under `dir` with its modification time. */
function scan(fs: FsSurface, path: PathSurface, dir: string, ignored: (target: string) => boolean): Record<string, number> {
  const seen: Record<string, number> = {};
  const pending = [dir];
  while (pending.length > 0) {
    const current = pending.pop()!;
    for (const name of fs.readdirSync(current)) {
      const target = path.join(current, name);
      if (ignored(target)) continue;
      const stat = fs.statSync(target);
      seen[target] = stat.mtimeMs;
      if (stat.isDirectory()) pending.push(target);
    }
  }
  return seen;
}

export const parcelWatcherReplacement: ModuleReplacement = ({ builtin }) => {
  const fs = builtin('fs') as FsSurface;
  const path = builtin('path') as PathSurface;
  /** Per directory, per callback: the watch to close. A callback subscribed twice to one directory is one subscription, as in the package. */
  const subscriptions = new Map<string, Map<SubscribeCallback, () => void>>();

  function unsubscribe(dir: string, fn: SubscribeCallback): Promise<void> {
    const root = path.resolve(dir);
    const ofDir = subscriptions.get(root);
    ofDir?.get(fn)?.();
    ofDir?.delete(fn);
    if (ofDir?.size === 0) subscriptions.delete(root);
    return Promise.resolve();
  }

  async function subscribe(dir: string, fn: SubscribeCallback, options?: WatcherOptions): Promise<{ unsubscribe(): Promise<void> }> {
    const root = path.resolve(dir);
    const ignored = ignoreMatcher(path, root, options);
    await unsubscribe(root, fn);
    let pending = new Map<string, WatcherEvent['type']>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const flush = () => {
      timer = undefined;
      const events = [...pending].map(([target, type]): WatcherEvent => ({ type, path: target }));
      pending = new Map();
      if (events.length > 0) fn(null, events);
    };
    const watcher = fs.watch(root, { recursive: true }, (event, relative) => {
      const target = path.join(root, relative);
      if (target === root || ignored(target)) return;
      const before = pending.get(target);
      // `rename` is the entry appearing or going; which, the tree says. Within one batch: made-then-changed is still a create, and made-then-removed never happened.
      const type: WatcherEvent['type'] = event === 'change' ? 'update' : fs.existsSync(target) ? 'create' : 'delete';
      if (before === 'create' && type === 'delete') pending.delete(target);
      else pending.set(target, before === 'create' && type === 'update' ? 'create' : type);
      timer ??= setTimeout(flush, BATCH_MS);
    });
    const ofDir = subscriptions.get(root) ?? new Map<SubscribeCallback, () => void>();
    subscriptions.set(root, ofDir);
    ofDir.set(fn, () => {
      if (timer !== undefined) clearTimeout(timer);
      watcher.close();
    });
    return { unsubscribe: () => unsubscribe(root, fn) };
  }

  async function writeSnapshot(dir: string, snapshot: string, options?: WatcherOptions): Promise<string> {
    const root = path.resolve(dir);
    const file = path.resolve(snapshot);
    fs.writeFileSync(file, JSON.stringify(scan(fs, path, root, ignoreMatcher(path, root, options))));
    return file;
  }

  async function getEventsSince(dir: string, snapshot: string, options?: WatcherOptions): Promise<WatcherEvent[]> {
    const root = path.resolve(dir);
    const before = JSON.parse(fs.readFileSync(path.resolve(snapshot), 'utf8')) as Record<string, number>;
    const now = scan(fs, path, root, ignoreMatcher(path, root, options));
    const events: WatcherEvent[] = [];
    for (const [target, modified] of Object.entries(now)) {
      if (!(target in before)) events.push({ type: 'create', path: target });
      else if (before[target] !== modified) events.push({ type: 'update', path: target });
    }
    for (const target of Object.keys(before)) if (!(target in now)) events.push({ type: 'delete', path: target });
    return events;
  }

  return { subscribe, unsubscribe, writeSnapshot, getEventsSince };
};
