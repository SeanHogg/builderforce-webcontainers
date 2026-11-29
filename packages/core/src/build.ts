import { VirtualFileSystem, type FileTree } from './vfs.js';
import type { Bundler, BundleOutput } from './bundler.js';
import type { PackageCdnFactory } from './packageCdn.js';
import { esmShCdnFactory } from './packageCdn.js';
import { noComponentCompilers, type ComponentCompilers } from './components.js';
import { detectProject, type ProjectProfile } from './detectProject.js';
import { readProjectConfig } from './projectConfig.js';
import { buildDefine } from './compileScript.js';
import { createBuildHost } from './buildHost.js';
import { listStaticFiles } from './staticDirs.js';
import { rewriteBuiltHtml } from './buildHtml.js';
import { discoverPages, inlineModuleSources, pageBase, pageEntryPoints } from './buildPages.js';
import { noStyleCompilers, type StyleCompilers } from './styles/compilers.js';
import { createStyleImportHost, type StyleImportHostOptions } from './styles/imports.js';

/**
 * `npm run build`, in the browser: the project in, a deployable static site out.
 *
 * The output needs no server and no node_modules — packages load from the CDN at
 * the same pinned, deduped URLs the dev server uses (production builds) — so it
 * can be uploaded as-is to any static host. Every file under `assets/` has a
 * content hash in its name and can be cached forever.
 */
export interface BuildOptions {
  /** The project: a file system, or files as `writeTree()` takes them. */
  files: VirtualFileSystem | FileTree;
  bundler: Bundler;
  /** Package CDN factory (called with `dev: false`). Default: esm.sh. */
  cdn?: PackageCdnFactory;
  /** `.vue` / `.svelte` compilers, needed when the project has components. */
  components?: ComponentCompilers;
  /** Sass / Less compilers, needed when the project has `.scss`, `.sass` or `.less` files. */
  styles?: StyleCompilers;
  /** Where Sass/Less package imports are fetched from when not installed (default jsDelivr). */
  styleImports?: Pick<StyleImportHostOptions, 'fetchText' | 'packageFileUrl'>;
  /**
   * Where the site will be served from. `./` (default) works from any directory;
   * an absolute base (`/app/`, `https://cdn.example.com/site/`) is used verbatim.
   */
  base?: string;
  /** Default true. */
  minify?: boolean;
}

export interface BuiltFile {
  /** Relative to the site root (`index.html`, `assets/main-1a2b3c4d.js`). */
  path: string;
  data: Uint8Array;
}

export interface BuildResult {
  files: BuiltFile[];
  profile: ProjectProfile;
}

const encoder = new TextEncoder();

function toFileSystem(files: BuildOptions['files']): VirtualFileSystem {
  if (files instanceof VirtualFileSystem) return files;
  const fs = new VirtualFileSystem();
  fs.writeTree(files);
  return fs;
}

/** `''`, `.` and `./` all mean relative; anything else gets its trailing slash. */
export function normalizeBase(base: string | undefined): string {
  if (!base || base === '.' || base === './') return './';
  return base.endsWith('/') ? base : `${base}/`;
}

function toBytes(contents: string | Uint8Array): Uint8Array {
  return typeof contents === 'string' ? encoder.encode(contents) : contents;
}

export async function buildProject(options: BuildOptions): Promise<BuildResult> {
  const fs = toFileSystem(options.files);
  const base = normalizeBase(options.base);
  const profile = detectProject(fs);
  if (!profile.supported || !profile.htmlPath) throw new Error(profile.reason ?? 'This project cannot be built here.');

  const config = readProjectConfig(fs, 'production');
  const cdn = await (options.cdn ?? esmShCdnFactory)(config.dependencies, { dev: false });
  const pages = discoverPages(fs, profile);
  const entryPoints = pageEntryPoints(pages);

  const styles = {
    fs,
    dependencies: config.dependencies,
    styles: options.styles ?? noStyleCompilers,
    imports: createStyleImportHost({ fs, dependencies: config.dependencies, ...options.styleImports }),
  };
  const host = createBuildHost({ fs, config, cdn, components: options.components ?? noComponentCompilers, styles, profile, base, transformer: options.bundler.transformer, virtualModules: inlineModuleSources(pages) });
  const bundled: BundleOutput = entryPoints.length
    ? await options.bundler.bundle({
      entryPoints,
      host,
      // Angular's production builds define `ngDevMode` false, dropping its dev-only checks.
      define: { ...buildDefine(config, base, 'production'), ...(profile.framework === 'angular' ? { ngDevMode: 'false' } : {}) },
      jsx: config.jsx,
      minify: options.minify ?? true,
      typescript: config.typescript,
    })
    : { files: [], entries: {} };

  const out = new Map<string, Uint8Array>();
  // Static files (public/, Angular assets) first, so a generated file of the same name wins.
  const pagePaths = new Set(pages.map((page) => page.htmlPath));
  for (const [output, path] of listStaticFiles(fs, profile.staticDirs)) {
    if (!pagePaths.has(path)) out.set(output, toBytes(fs.readFile(path) ?? ''));
  }
  for (const [path, data] of host.assets) out.set(path, data);
  for (const file of bundled.files) out.set(file.path, file.contents);
  for (const page of pages) {
    const html = rewriteBuiltHtml(page.html, {
      base: pageBase(base, page.outputPath),
      entries: page.entries,
      outputs: bundled.entries,
      inject: page.inject,
      inlineModules: page.inlineModules,
    });
    out.set(page.outputPath, encoder.encode(html));
  }

  const files = [...out].map(([path, data]) => ({ path, data })).sort((a, b) => a.path.localeCompare(b.path));
  return { files, profile };
}
