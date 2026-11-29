import type { VirtualFileSystem } from './vfs.js';
import type { ProjectProfile } from './detectProject.js';
import { findHtmlEntries, findInlineModules, type HtmlEntry, type InlineModule } from './buildHtml.js';
import { readViteHtmlInputs } from './viteInputs.js';

/**
 * The pages of a production build. A project builds the pages its Vite config
 * lists in `build.rollupOptions.input`; with none listed it builds its one page
 * (`index.html`, or CRA's `public/index.html`), as before. Every page's entries —
 * module scripts, stylesheets and inline module scripts — go to the bundler in
 * ONE pass, so code the pages share lands in shared chunks.
 */
export interface BuildPage {
  /** The page's VFS file. */
  htmlPath: string;
  /** Where it is written, relative to the site root: the same relative path as the source, as in Vite. */
  outputPath: string;
  html: string;
  entries: HtmlEntry[];
  inlineModules: InlineModule[];
  /** Entry script to add when the page has none of its own (CRA). */
  inject?: string;
}

export function discoverPages(fs: VirtualFileSystem, profile: Pick<ProjectProfile, 'htmlPath' | 'entry'>): BuildPage[] {
  const main = profile.htmlPath!;
  const configured = readViteHtmlInputs(fs);
  return (configured.length ? configured : [main]).map((htmlPath) => {
    const html = fs.readText(htmlPath) ?? '';
    const entries = findHtmlEntries(fs, html, htmlPath);
    // CRA pages carry no module script; the dev server injects the entry, so does the build.
    const inject = htmlPath === main && profile.entry && !entries.some((entry) => entry.tag === 'script') ? profile.entry : undefined;
    // The profile's own page is the site's `index.html` wherever it lives (CRA's is `public/index.html`).
    const outputPath = htmlPath === main ? 'index.html' : htmlPath.slice(1);
    return { htmlPath, outputPath, html, entries, inlineModules: findInlineModules(html, htmlPath), ...(inject ? { inject } : {}) };
  });
}

/** Every module the pages need bundled, each once: entries and the injected entry, then inline scripts. */
export function pageEntryPoints(pages: readonly BuildPage[]): string[] {
  const paths = new Set<string>();
  for (const page of pages) {
    for (const entry of page.entries) paths.add(entry.path);
    if (page.inject) paths.add(page.inject);
  }
  for (const page of pages) for (const module of page.inlineModules) paths.add(module.path);
  return [...paths];
}

/** The inline scripts as virtual modules, path → source (see `BuildHostOptions.virtualModules`). */
export function inlineModuleSources(pages: readonly BuildPage[]): Map<string, string> {
  return new Map(pages.flatMap((page) => page.inlineModules.map((module): [string, string] => [module.path, module.source])));
}

/**
 * The base a page's URLs are written against. An absolute base is the same for
 * every page; a relative one is relative to the page, so a page in `docs/` reaches
 * the site root with `../`.
 */
export function pageBase(base: string, outputPath: string): string {
  if (!base.startsWith('.')) return base;
  const depth = outputPath.split('/').length - 1;
  return depth ? '../'.repeat(depth) : './';
}
