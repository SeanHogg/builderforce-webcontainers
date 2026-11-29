import type { VueCompilerSfcLike } from '../../vueCompiler.js';

/**
 * Type-checking inside `.vue` / `.svelte` files. TypeScript only reads `.ts`, so
 * each component with a TypeScript script becomes a VIRTUAL file beside it
 * (`/src/App.vue` → `/src/App.vue.ts`) that the compiler host serves; an import
 * of the component resolves to it, so its props are typed instead of `any`.
 * Diagnostics inside it are mapped back to the component's own line and column.
 */
export interface VirtualComponent {
  /** The component's VFS path, `/src/App.vue`. */
  path: string;
  /** What the compiler host serves and the program checks: `/src/App.vue.ts`. */
  virtualPath: string;
  text: string;
  /**
   * The component line/column of a position in {@link text}; undefined where nothing
   * of the user's maps (glue the extraction added), which drops that diagnostic.
   */
  locate(offset: number): { line: number; column: number } | undefined;
  /** TypeScript codes not reported inside this component (Vue templates are not analysed, so "unused" is unknowable). */
  ignoreCodes?: ReadonlySet<number>;
}

/** The part of `@vue/compiler-sfc` the extraction uses — the same parse the dev server compiles with. */
export type VueScriptParser = Pick<VueCompilerSfcLike, 'parse'>;

/** `svelte2tsx`'s API as far as it is used, and the declaration files its output is typed against. */
export interface SvelteTsx {
  svelte2tsx(
    source: string,
    options: { filename: string; isTsFile: boolean; mode: 'ts'; emitOnTemplateError: boolean },
  ): { code: string; map: { mappings: string } };
  /** `svelte-shims-v4.d.ts` and `svelte-jsx-v4.d.ts` of the same svelte2tsx version: ambient helpers the output calls. */
  shims: ReadonlyArray<{ name: string; text: string }>;
}

/**
 * Where the compilers come from, loaded only for a project that has the file kind
 * (as {@link ComponentCompilers} are). The browser worker passes CDN loaders;
 * Node tests pass the npm packages or a double.
 */
export interface ComponentScriptProviders {
  vue?(dependencies: Readonly<Record<string, string>>): Promise<VueScriptParser>;
  svelte?(dependencies: Readonly<Record<string, string>>): Promise<SvelteTsx>;
}
