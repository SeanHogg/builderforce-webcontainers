import type { ComponentScriptProviders, FetchLike, SvelteTsx, VueScriptParser } from '@seanhogg/builderforce-webcontainers-core/check';
import { memoizedLoader, nativeImport, rangeOf, type ImportModule } from '../cdnModules.js';
import { defaultVueCompilerUrl } from '../componentCompilers.js';

/**
 * Where the checker gets the compilers that turn a component's script into
 * TypeScript: `@vue/compiler-sfc`'s parse (the same browser build the dev server
 * compiles `.vue` with) and `svelte2tsx`. Both load on first use, so a project
 * with no `.vue` / `.svelte` file downloads neither.
 */
export const SVELTE2TSX_VERSION = '0.7.63';
export const DEFAULT_SVELTE2TSX_URL = `https://esm.sh/svelte2tsx@${SVELTE2TSX_VERSION}`;
/** svelte2tsx's ambient declarations, typed against by every generated component. */
const SVELTE2TSX_SHIMS = ['svelte-shims-v4.d.ts', 'svelte-jsx-v4.d.ts'];
const SVELTE2TSX_FILES = `https://cdn.jsdelivr.net/npm/svelte2tsx@${SVELTE2TSX_VERSION}`;

export interface ComponentProviderOptions {
  /** Loads a module by URL. Default: native `import()`. */
  importModule?: ImportModule;
  /** `svelte2tsx` as an ES module. Default: esm.sh at {@link SVELTE2TSX_VERSION}. */
  svelte2tsxUrl?: string;
  /** Fetches the shim declaration files. */
  fetch: FetchLike;
}

export function createComponentProviders(options: ComponentProviderOptions): ComponentScriptProviders {
  const load = memoizedLoader<unknown>(options.importModule ?? nativeImport);
  return {
    vue: (dependencies) => load(defaultVueCompilerUrl(rangeOf(dependencies, 'vue', '3')), (module) => module) as Promise<VueScriptParser>,
    async svelte() {
      const module = (await load(options.svelte2tsxUrl ?? DEFAULT_SVELTE2TSX_URL, (loaded) => loaded)) as Pick<SvelteTsx, 'svelte2tsx'>;
      const shims = await Promise.all(
        SVELTE2TSX_SHIMS.map(async (name) => {
          const response = await options.fetch(`${SVELTE2TSX_FILES}/${name}`);
          if (!response.ok) throw new Error(`Could not fetch ${name} for svelte2tsx (${response.url}).`);
          return { name, text: await response.text() };
        }),
      );
      return { svelte2tsx: module.svelte2tsx, shims };
    },
  };
}
