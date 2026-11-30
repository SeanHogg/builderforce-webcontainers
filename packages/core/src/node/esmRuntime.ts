/**
 * The runtime half of the ESM → CommonJS rewrite (esm.ts): the helpers a rewritten
 * module's wrapper receives as `__bfwc_*` parameters. The loader (loader.ts) supplies
 * how a specifier loads; everything about how exports, imports and live reads behave
 * lives here.
 */
import { ESM_MARK } from './esm.js';

export interface EsmRuntimeDeps {
  /** Load (evaluating if need be) what an ES module imports. */
  load(specifier: string): { exports: any; __tla?: Promise<unknown> };
  /** What `import` sees of a module: its ES namespace, or `{ default: module.exports, ...named }`. */
  namespaceOf(exports: any): any;
  meta: object;
}

/**
 * [import, import(), import.meta, define exports, `export *`, live read, pending, ready, snap],
 * in the order of the loader's helper names.
 */
export function createEsmRuntime({ load, namespaceOf, meta }: EsmRuntimeDeps): unknown[] {
  /** Top-level awaits still running among the imports evaluated so far. */
  const awaiting: Promise<unknown>[] = [];
  const importSync = (specifier: string) => {
    const loaded = load(specifier);
    if (loaded.__tla) awaiting.push(loaded.__tla);
    return namespaceOf(loaded.exports);
  };
  const dynamic = async (specifier: string) => {
    const loaded = load(String(specifier));
    if (loaded.__tla) await loaded.__tla;
    return namespaceOf(loaded.exports);
  };
  const define = (exports: any, getters: Record<string, () => unknown>) => {
    Object.defineProperty(exports, '__esModule', { value: true });
    Object.defineProperty(exports, ESM_MARK, { value: true });
    for (const [name, get] of Object.entries(getters)) Object.defineProperty(exports, name, { enumerable: true, configurable: true, get });
  };
  const star = (exports: any, ns: any) => {
    for (const key of Object.keys(ns)) {
      if (key === 'default' || key === '__esModule' || Object.prototype.hasOwnProperty.call(exports, key)) continue;
      Object.defineProperty(exports, key, { enumerable: true, configurable: true, get: () => ns[key] });
    }
  };
  // An import's snapshot (`const a = …`) tolerates a cyclic binding still in its TDZ; any later
  // read of it (the rewritten use sites) throws the ReferenceError, as an ES module's does.
  let snapshotting = false;
  const snap = (on: boolean) => {
    snapshotting = on;
  };
  const get = (ns: any, key: string) => {
    try {
      return ns[key];
    } catch (error) {
      if (snapshotting && error instanceof ReferenceError) return undefined;
      throw error;
    }
  };
  const pending = () => awaiting.length > 0;
  const ready = () => Promise.all(awaiting);
  return [importSync, dynamic, meta, define, star, get, pending, ready, snap];
}
