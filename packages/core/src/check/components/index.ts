import type * as TS from '@typescript/typescript6';
import type { VirtualFileSystem } from '../../vfs.js';
import { extname } from '../../paths.js';
import type { CheckDiagnostic } from '../diagnostics.js';
import { extractSvelteComponent } from './svelte.js';
import type { ComponentScriptProviders, VirtualComponent } from './types.js';
import { extractVueComponent } from './vue.js';

export type { ComponentScriptProviders, SvelteTsx, VirtualComponent, VueScriptParser } from './types.js';

export const COMPONENT_SHIM_DIR = '/__bfwc_components__';

/** The generated modules for a project's components, and the files they are typed against. */
export interface ComponentSources {
  /** By virtual path (`/src/App.vue.ts`). */
  components: ReadonlyMap<string, VirtualComponent>;
  /** Ambient declarations the generated code needs (svelte2tsx's shims), by virtual path. */
  ambient: ReadonlyMap<string, string>;
  /** Components whose script could not be extracted. */
  problems: CheckDiagnostic[];
}

export const NO_COMPONENTS: ComponentSources = { components: new Map(), ambient: new Map(), problems: [] };

const COMPONENT_FILE = /\.(?:vue|svelte)$/;

/** Every root a program needs beyond the project's own: generated modules and their ambient declarations. */
export function componentRoots(sources: ComponentSources): string[] {
  return [...sources.components.keys(), ...sources.ambient.keys()];
}

/** The text of a generated file, undefined for any other path. */
export function componentText(sources: ComponentSources, path: string): string | undefined {
  return sources.components.get(path)?.text ?? sources.ambient.get(path);
}

function problem(path: string, found: { message: string; line: number; column: number }): CheckDiagnostic {
  return { file: path.slice(1), ...found, code: 1, category: 'error', source: 'component' };
}

export async function buildComponentSources(
  fs: VirtualFileSystem,
  providers: ComponentScriptProviders | undefined,
  dependencies: Readonly<Record<string, string>>,
): Promise<ComponentSources> {
  const paths = providers ? fs.list().filter((path) => COMPONENT_FILE.test(path) && !path.includes('/node_modules/')) : [];
  if (!providers || !paths.length) return NO_COMPONENTS;

  const components = new Map<string, VirtualComponent>();
  const ambient = new Map<string, string>();
  const problems: CheckDiagnostic[] = [];
  const vuePaths = paths.filter((path) => extname(path) === '.vue');
  const sveltePaths = paths.filter((path) => extname(path) === '.svelte');
  const add = (path: string, found: { component?: VirtualComponent; problem?: { message: string; line: number; column: number } }) => {
    // `A.svelte` + a real rune module `A.svelte.ts` (components.ts isSvelteModule) would share a path: keep the user's file.
    if (found.component && fs.isFile(found.component.virtualPath)) {
      problems.push(problem(path, { message: `${found.component.virtualPath.slice(1)} exists; the component's script is not checked.`, line: 1, column: 1 }));
      return;
    }
    if (found.component) components.set(found.component.virtualPath, found.component);
    if (found.problem) problems.push(problem(path, found.problem));
  };

  if (vuePaths.length && providers.vue) {
    const parser = await providers.vue(dependencies);
    for (const path of vuePaths) add(path, extractVueComponent(parser, path, fs.readText(path) ?? ''));
  }
  if (sveltePaths.length && providers.svelte) {
    const tsx = await providers.svelte(dependencies);
    for (const path of sveltePaths) add(path, extractSvelteComponent(tsx, path, fs.readText(path) ?? ''));
    if (components.size) for (const shim of tsx.shims) ambient.set(`${COMPONENT_SHIM_DIR}/${shim.name}`, shim.text);
  }
  return { components, ambient, problems };
}

/**
 * Where a diagnostic reported in a generated module lies in its component.
 * `null` drops it (glue code, or an "unused" the template may use); `undefined`
 * means the diagnostic is not in a generated module.
 */
export function relocateDiagnostic(
  sources: ComponentSources,
  diagnostic: TS.Diagnostic,
): { file: string; line: number; column: number } | null | undefined {
  const fileName = diagnostic.file?.fileName;
  if (fileName === undefined) return undefined;
  const component = sources.components.get(fileName);
  if (!component) return sources.ambient.has(fileName) ? null : undefined;
  if (component.ignoreCodes?.has(diagnostic.code) || diagnostic.start === undefined) return null;
  const at = component.locate(diagnostic.start);
  return at ? { file: component.path.slice(1), ...at } : null;
}
