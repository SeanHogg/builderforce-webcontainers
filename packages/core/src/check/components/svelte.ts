import { createLocator } from '../sourceMap.js';
import type { SvelteTsx, VirtualComponent } from './types.js';

/**
 * A `.svelte` file as TypeScript through `svelte2tsx` (the transform the Svelte
 * language tools use), with its source map turned into the locator that sends a
 * diagnostic back to the component's own line and column. Only components with a
 * TypeScript script are checked; a JavaScript one stays `any`.
 */

const TS_SCRIPT = /<script\b[^>]*\b(?:lang|type)\s*=\s*["'](?:ts|typescript|text\/typescript)["']/i;

export const hasTypeScriptScript = (source: string): boolean => TS_SCRIPT.test(source);

export interface SvelteExtraction {
  component?: VirtualComponent;
  problem?: { message: string; line: number; column: number };
}

export function extractSvelteComponent(tsx: SvelteTsx, path: string, source: string): SvelteExtraction {
  if (!hasTypeScriptScript(source)) return {};
  try {
    const { code, map } = tsx.svelte2tsx(source, { filename: path, isTsFile: true, mode: 'ts', emitOnTemplateError: true });
    return { component: { path, virtualPath: `${path}.ts`, text: code, locate: createLocator(code, map.mappings) } };
  } catch (error) {
    return { problem: { message: error instanceof Error ? error.message : String(error), line: 1, column: 1 } };
  }
}
