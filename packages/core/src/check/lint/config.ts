import type { VirtualFileSystem } from '../../vfs.js';
import type { LintOptions } from './types.js';

/**
 * Evaluating the project's flat config (`eslint.config.*`) without Node: the
 * config is loaded through the runtime's own in-VFS module system (node/loader),
 * so its relative imports and anything installed under the project's
 * `node_modules` resolve exactly as they do for `node` in the container. Imports
 * that are not installed come from {@link LintOptions.modules}.
 */
export const CONFIG_FILES = ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cts'] as const;
const TYPESCRIPT_CONFIG = /\.[mc]?ts$/;

/** The project's flat config path (`/eslint.config.js`), the way ESLint orders them, or undefined. */
export function findFlatConfig(fs: VirtualFileSystem): string | undefined {
  return CONFIG_FILES.map((name) => `/${name}`).find((path) => fs.isFile(path));
}

/** An ES module value as the loader hands `import` its namespace: marked, so `default` is the module's own default. */
function asModule(value: unknown, marker: PropertyKey): unknown {
  if (typeof value !== 'object' || value === null || !('default' in value || '__esModule' in value)) return value;
  const copy = { ...(value as object) };
  Object.defineProperty(copy, marker, { value: true });
  return copy;
}

/** Just enough of `process` for the configs that read `process.env` or `process.cwd()`. */
const processStub = { env: {}, cwd: () => '/', platform: 'linux', versions: {}, argv: [] as string[] };

/**
 * The evaluated flat config of the project (an array of config objects), or the
 * `config` the caller passed. Throws, with the config's path in the message,
 * when the file cannot be loaded; resolves undefined when the project has none.
 */
export async function loadFlatConfig(fs: VirtualFileSystem, options: LintOptions): Promise<{ config: unknown; path?: string } | undefined> {
  if (options.config !== undefined) return { config: asArray(await options.config) };
  const path = findFlatConfig(fs);
  if (!path) return undefined;
  // Only an on-disk lint config needs the Node loader and its parser.
  const [{ createModuleSystem }, { ESM_MARK, esmReady, esmToCjs }] = await Promise.all([
    import('../../node/loader.js'),
    import('../../node/esm.js'),
  ]);
  await esmReady;

  const modules = options.modules ?? {};
  const names = (specifier: string) => specifier.replace(/^node:/, '');
  const system = createModuleSystem({
    fs,
    isBuiltin: (name) => Object.hasOwn(modules, names(name)),
    builtin: (name) => asModule(modules[names(name)], ESM_MARK),
    globals: { process: processStub },
    // No `syncSpawn`: the lint host has no system to spawn on, so the sucrase-backed esbuild transform is intended here.
  });

  if (TYPESCRIPT_CONFIG.test(path)) {
    if (!options.transformConfig) throw new Error(`${path.slice(1)} is TypeScript: pass \`transformConfig\` (esbuild) to load it.`);
    const javascript = await options.transformConfig(fs.readText(path) ?? '', path);
    // Only the config file is transpiled; a TypeScript module it imports would need the same, so it is refused, not mis-served.
    for (const ext of ['.ts', '.mts', '.cts']) {
      system.Module._extensions[ext] = (module, filename) => {
        if (filename !== path) throw new Error(`${filename}: only ${path.slice(1)} itself can be TypeScript when linting; import JavaScript from it.`);
        module._compile(esmToCjs(javascript), filename, true);
      };
    }
  }

  const main = system.runMain(path);
  if (main.__tla) await main.__tla;
  const exports = main.exports as { default?: unknown } | unknown[];
  const config = Array.isArray(exports) || exports?.default === undefined ? exports : exports.default;
  return { config: asArray(await config), path: path.slice(1) };
}

/** A flat config is an array of config objects; a lone object is one entry. */
function asArray(config: unknown): unknown[] {
  return Array.isArray(config) ? config : [config];
}
