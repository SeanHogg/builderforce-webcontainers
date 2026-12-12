// Node module-resolution hook (registered by validation/dev.mjs). A module imported as `...?bfwc-g=N` from a built
// package drags the same query onto every file it imports from that package, so a REBUILT dist is loaded fresh
// (the ESM cache is keyed by URL). Dependencies outside the dist roots keep their normal, cached URLs.
// ONE function serves both registration paths: `module.registerHooks({ resolve })` (Node >= 22.15, in-thread, nextResolve
// is synchronous) and the legacy `module.register(url)` (off-thread loader, nextResolve returns a Promise).
import { relative, sep } from 'node:path';
import { CORE_DIST, DIST, REPO_ROOT } from '../lib/paths.mjs';

const KEY = 'bfwc-g';
const MARK = `${KEY}=`;
/** The built packages a rebuild replaces: the browser package (launcher) and core (the runtime it imports). */
// The URL fragments come from lib/paths.mjs (relative to the repo, forward slashes), never respelled here.
const fragment = (dist) => `/${relative(REPO_ROOT, dist).split(sep).join('/')}/`;
const DIST_ROOTS = [fragment(DIST), fragment(CORE_DIST)];

export function resolve(specifier, context, nextResolve) {
  const apply = (result) => {
    const parent = context.parentURL;
    if (!parent || !parent.includes(`?${MARK}`) || !result.url.startsWith('file:') || result.url.includes(MARK)) return result;
    if (!DIST_ROOTS.some((root) => result.url.includes(root))) return result;
    const generation = new URL(parent).searchParams.get(KEY);
    return { ...result, url: `${result.url}?${MARK}${generation}` };
  };
  const result = nextResolve(specifier, context);
  return typeof result?.then === 'function' ? result.then(apply) : apply(result);
}
