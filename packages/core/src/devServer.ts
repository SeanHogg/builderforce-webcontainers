import type { FsChange, VirtualFileSystem } from './vfs.js';
import type { Transformer } from './transformer.js';
import type { PackageCdn, PackageCdnFactory } from './packageCdn.js';
import { esmShCdnFactory, withPinnedDependencies } from './packageCdn.js';
import { componentKindFor, noComponentCompilers, type ComponentCompilers } from './components.js';
import { resolveStaticFile } from './staticDirs.js';
import { isConfigFile, readProjectConfig, readRuntimeDependencyNames, type ProjectConfig } from './projectConfig.js';
import { detectProject, type ProjectProfile } from './detectProject.js';
import { compileScript, isScriptPath, moduleUrl, type ImportQuery } from './compileScript.js';
import { compileComponent } from './compileComponent.js';
import { transformHtml } from './html.js';
import { attributionEnabled, type AttributionSetting } from './attribution.js';
import { jsonToModule, rawToModule, urlToModule } from './styleModules.js';
import { packageStylesheetModule, previewCss, stylesheetModule, type DevStyleContext } from './devStyles.js';
import { loaderFor } from './transformer.js';
import { extname, normalizePath } from './paths.js';
import { baseToProject, rootedFileSystem } from './rootedFs.js';
import { JS_MIME, mimeFor } from './mime.js';
import { noStyleCompilers, type StyleCompilers } from './styles/compilers.js';
import { createStyleImportHost, type StyleImportHost, type StyleImportHostOptions } from './styles/imports.js';
import { isStylesheet } from './styles/languages.js';
import { packageStyleSpecifier } from './styles/packageStyles.js';
import { ModuleGraph } from './hot/moduleGraph.js';
import { planUpdate } from './hot/planUpdate.js';
import { componentNames, hookSignature, refreshFacts, refreshFooter, refreshRuntimePins, usesReactRefresh } from './hot/reactRefresh.js';
import type { PreviewUpdate } from './hot/client.js';

export interface ServedFile {
  status: number;
  headers: Record<string, string>;
  body: string | Uint8Array;
}

export interface DevServerOptions {
  fs: VirtualFileSystem;
  transformer: Transformer;
  /** The URL the preview is served under, ending in `/` (`/__bfwc/<id>/`). */
  base: string;
  /** Package CDN factory, given the project's dependency ranges. Default: esm.sh. */
  cdn?: PackageCdnFactory;
  /** `.vue` / `.svelte` / Angular compilers. Without them, requesting a component is an error. */
  components?: ComponentCompilers;
  /** Sass / Less compilers. Without them, requesting a `.scss` or `.less` file is an error. */
  styles?: StyleCompilers;
  /** Where Sass/Less package imports are fetched from when not installed (default jsDelivr). */
  styleImports?: Pick<StyleImportHostOptions, 'fetchText' | 'packageFileUrl'>;
  /** The "Built with Builderforce.ai" badge in served pages. Default true; a predicate is asked per page served. */
  attribution?: AttributionSetting;
  /** Host scripts (JavaScript source) run in every preview page before the app. */
  previewScripts?: readonly string[];
  /** The runtime's nonce, put in the bridge of every served page (the host accepts preview messages only with it). */
  previewNonce?: string;
  /**
   * Hot updates: stylesheets swap and React components re-render in place on an
   * edit, keeping state (see {@link DevServer.planUpdate}). Default true.
   */
  hot?: boolean;
  /** A project-relative HTML file served at `/` instead of `index.html` (`detectProject`'s `page`). */
  page?: string;
}

const NO_STORE = { 'cache-control': 'no-store' };
const CSS_MIME = mimeFor('.css');

/**
 * Documents opt into COEP so the preview can be framed by a cross-origin-isolated
 * host (one running WebGPU, WASM threads or WebContainers): an isolated page
 * refuses any nested document that does not. `credentialless` is harmless when the
 * host is not isolated — package modules are CORS fetches anyway, and cross-origin
 * images still load, just without cookies. CORP `cross-origin` lets such a host
 * frame the preview when it is served from a separate origin (relay mode).
 */
const DOCUMENT_HEADERS = {
  'cross-origin-embedder-policy': 'credentialless',
  'cross-origin-resource-policy': 'cross-origin',
};

/** Whether any segment of `path` starts with a dot (`.well-known` excepted): a dotfile or dot-directory the preview never serves. */
export function hasDotSegment(path: string): boolean {
  return path.split('/').some((segment) => segment.startsWith('.') && segment !== '.well-known');
}

function reply(status: number, contentType: string, body: string | Uint8Array): ServedFile {
  const document = contentType.startsWith('text/html') ? DOCUMENT_HEADERS : undefined;
  return { status, headers: { 'content-type': contentType, ...NO_STORE, ...document }, body };
}

/** A module that throws — evaluated in the preview, it reaches the error bridge. */
function errorModule(message: string): ServedFile {
  return reply(200, JS_MIME, `throw new Error(${JSON.stringify(message)});`);
}

function parseQuery(search: string): ImportQuery | undefined {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  if (params.has('raw')) return 'raw';
  if (params.has('url')) return 'url';
  if (params.has('import')) return 'import';
  return undefined;
}

/** Angular reports bootstrap failures and template errors through console.error, not as uncaught errors (see errorBridgeScript). */
const forwardsConsoleErrors = (profile: ProjectProfile): boolean => profile.framework === 'angular';

const isHtmlFile = (path: string): boolean => {
  const ext = extname(path);
  return ext === '.html' || ext === '.htm';
};

/** Adding or removing a file, or touching config or HTML, can change how OTHER files resolve. */
function isStructuralChange(change: FsChange): boolean {
  return change.type !== 'write' || change.created === true || isConfigFile(change.path) || isHtmlFile(change.path);
}

/**
 * The dev server: request path in, response out. It does not listen on anything —
 * the host decides how requests arrive (a service worker in the browser, a plain
 * function call in tests), which is what keeps it runtime-agnostic.
 *
 * Responses are cached per (file, query) and validated against the file's VFS
 * version. Editing a file evicts it and everything that read it; creating or
 * deleting a file, or touching a config file, clears everything.
 *
 * While serving, it records what the preview loaded and what imports what (the
 * {@link ModuleGraph}); {@link planUpdate} turns an edit into a hot update from it.
 */
export class DevServer {
  private config?: ProjectConfig;
  private cdn?: Promise<PackageCdn>;
  private styleImports?: StyleImportHost;
  private profileCache?: ProjectProfile;
  private readonly cache = new Map<string, { version: number; file: ServedFile }>();
  private readonly graph = new ModuleGraph();
  private unwatch: () => void;
  private readonly hot: boolean;
  private previewScripts: readonly string[];
  /** The directory of `options.fs` served at `base` (`/`: all of it), and the view of it every read goes through. */
  private root = '/';
  private fs: VirtualFileSystem;

  constructor(private readonly options: DevServerOptions) {
    if (!options.base.endsWith('/')) throw new Error('DevServer base must end with "/"');
    this.previewScripts = options.previewScripts ?? [];
    this.hot = options.hot !== false;
    this.fs = options.fs;
    this.unwatch = this.fs.watch((change) => this.onChange(change));
  }

  dispose(): void {
    this.unwatch();
    this.cache.clear();
    this.graph.clear();
  }

  /** The directory served at `base`, relative to `options.fs` (`/` by default). */
  get servedRoot(): string {
    return this.root;
  }

  /**
   * Serve the project in `root` (a directory of `options.fs`, e.g. `/web` of a
   * project whose frontend lives there) at `base`: its `index.html`, `src/` and
   * config, as if it were the whole file system. A dev-server handoff (`vite`,
   * `ng serve`) run in that directory sets it. Everything cached is dropped.
   */
  setRoot(root: string): void {
    const next = normalizePath(root);
    if (next === this.root) return;
    this.unwatch();
    this.root = next;
    this.fs = next === '/' ? this.options.fs : rootedFileSystem(this.options.fs, next);
    this.unwatch = this.fs.watch((change) => this.onChange(change));
    this.onChange({ type: 'remove', path: '/' }); // structural: forget everything
  }

  /** Replace the host scripts injected into preview pages; takes effect on the next page load. */
  setPreviewScripts(scripts: readonly string[]): void {
    this.previewScripts = [...scripts];
    for (const key of [...this.cache.keys()]) if (isHtmlFile(key.slice(0, key.indexOf('?')))) this.cache.delete(key);
  }

  profile(): ProjectProfile {
    return (this.profileCache ??= detectProject(this.fs, { page: this.options.page }));
  }

  async handle(requestPath: string, search = ''): Promise<ServedFile> {
    const { fs } = this;
    const path = normalizePath(decodeURIComponent(requestPath));
    // Dotfiles (`.env`, `.npmrc`, `.git/*`) hold secrets and config, never page content: 404 for any path segment starting with a dot.
    if (hasDotSegment(path)) return reply(404, 'text/plain; charset=utf-8', 'Not found');
    const query = parseQuery(search);
    const profile = this.profile();

    if (path === '/' || path === '/index.html' || path === profile.htmlPath) return this.serveDocument(profile);

    const specifier = packageStyleSpecifier(path);
    if (specifier !== undefined) return this.cached(path, `${path}?`, 0, () => this.producePackageStyle(specifier));

    const file = fs.isFile(path) ? path : resolveStaticFile(fs, profile.staticDirs, path);
    if (!file) {
      // An extension-less path is a client-side route: serve the app (SPA fallback).
      if (!extname(path) && !query) return this.serveDocument(profile);
      return query || isScriptPath(path) ? errorModule(`Cannot find module ${path}`) : reply(404, 'text/plain; charset=utf-8', `Not found: ${path}`);
    }
    // A page's badge can be toggled at runtime, so it is part of the page's cache key.
    const badge = isHtmlFile(file) ? attributionEnabled(this.options.attribution) : undefined;
    const key = `${file}?${query ?? ''}${badge === false ? '#no-badge' : ''}`;
    return this.cached(file, key, fs.version(file) ?? 0, () => this.produce(file, query, badge));
  }

  /**
   * What open previews should do about `changes` (one burst of edits): swap
   * stylesheets and re-render React components in place, or reload. Undefined
   * when nothing the preview loaded changed. Bumps the stamps of re-run modules,
   * so call it once per burst and send the result. `changes` are paths in
   * `options.fs`; those outside the served root (`setRoot`) are ignored.
   */
  planUpdate(projectChanges: readonly FsChange[]): PreviewUpdate | undefined {
    const changes = this.root === '/' ? projectChanges : projectChanges.flatMap((change) => {
      const path = baseToProject(this.root, change.path);
      return path === undefined ? [] : [{ ...change, path }];
    });
    if (!changes.length) return undefined;
    if (!this.hot || changes.some(isStructuralChange)) return { type: 'reload' };
    const plan = planUpdate({
      changed: [...new Set(changes.map((change) => change.path))],
      graph: this.graph,
      refresh: this.refreshEnabled(),
      hooksChanged: (path) => this.hooksChanged(path),
    });
    if (plan.reload) return { type: 'reload' };
    if (!plan.styles.length && !plan.boundaries.length) return undefined;

    const stamp = this.graph.bump(plan.touched);
    // Their importers' compiled output names the old stamps.
    for (const path of plan.touched) {
      this.evict(path);
      for (const importer of this.graph.importers(path)) this.evict(importer);
    }
    const { base } = this.options;
    return {
      type: 'update',
      styles: plan.styles.map((path) => ({ path: base + path.slice(1), url: moduleUrl(base, path, undefined, stamp), stamp })),
      modules: plan.boundaries.map((path) => moduleUrl(base, path, undefined, stamp)),
    };
  }

  private async cached(file: string, key: string, version: number, produce: () => Promise<ServedFile>): Promise<ServedFile> {
    this.graph.markServed(file);
    const hit = this.cache.get(key);
    if (hit && hit.version === version) return hit.file;
    const served = await produce();
    this.cache.set(key, { version, file: served });
    return served;
  }

  private evict(file: string): void {
    for (const key of [...this.cache.keys()]) if (key.startsWith(file + '?')) this.cache.delete(key);
  }

  private async produce(file: string, query: ImportQuery | undefined, badge: boolean | undefined): Promise<ServedFile> {
    const { fs } = this;
    const { base } = this.options;
    const ext = extname(file);
    const dependencies = new Set<string>();
    try {
      if (query === 'raw') return reply(200, JS_MIME, rawToModule(fs.readText(file) ?? ''));
      if (query === 'url') return reply(200, JS_MIME, urlToModule(base + file.slice(1)));
      const ctx = await this.context(dependencies);
      if (isStylesheet(file)) {
        const style = query === 'import' ? await stylesheetModule(ctx, file) : await previewCss(ctx, file);
        for (const loaded of style.loaded) dependencies.add(loaded);
        return reply(200, query === 'import' ? JS_MIME : CSS_MIME, style.body);
      }
      if (ext === '.json' && query === 'import') return reply(200, JS_MIME, jsonToModule(fs.readText(file) ?? ''));
      // Before plain scripts: an Angular project's `.ts` is a component too (and never takes React Refresh).
      if (componentKindFor(file, ctx.config.dependencies)) return reply(200, JS_MIME, await compileComponent(ctx, file));
      if (loaderFor(ext)) return reply(200, JS_MIME, await this.compileWithRefresh(ctx, file));
      if (isHtmlFile(file)) {
        return reply(200, mimeFor(ext), transformHtml(fs.readText(file) ?? '', { base, attribution: badge, scripts: this.previewScripts, nonce: this.options.previewNonce, forwardConsoleErrors: forwardsConsoleErrors(this.profile()) }));
      }
      return reply(200, mimeFor(ext), fs.readFile(file) ?? '');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return query || isScriptPath(file) ? errorModule(`${file}: ${message}`) : reply(500, 'text/plain; charset=utf-8', message);
    } finally {
      this.graph.setDependencies(file, dependencies);
    }
  }

  private async producePackageStyle(specifier: string): Promise<ServedFile> {
    try {
      return reply(200, JS_MIME, (await packageStylesheetModule(await this.context(new Set()), specifier)).body);
    } catch (error) {
      return errorModule(`${specifier}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** A script, with React Refresh registration appended when the preview runs it. */
  private async compileWithRefresh(ctx: DevStyleContext, file: string): Promise<string> {
    const code = await compileScript(ctx, file);
    if (!this.refreshEnabled()) return code;
    const names = componentNames(code);
    this.graph.setFacts(file, await refreshFacts(code, this.fs.readText(file) ?? '', names));
    return code + refreshFooter(file, names);
  }

  private hooksChanged(path: string): boolean {
    const facts = this.graph.factsOf(path);
    return !!facts && !!loaderFor(extname(path)) && hookSignature(this.fs.readText(path) ?? '') !== facts.hooks;
  }

  private projectConfig(): ProjectConfig {
    return (this.config ??= readProjectConfig(this.fs));
  }

  private refreshEnabled(): boolean {
    return this.hot && usesReactRefresh(this.projectConfig());
  }

  private async serveDocument(profile: ProjectProfile): Promise<ServedFile> {
    if (!profile.supported || !profile.htmlPath) {
      return reply(501, 'text/html; charset=utf-8', `<!doctype html><meta charset="utf-8"><p>${profile.reason ?? 'Unsupported project.'}</p>`);
    }
    const html = this.fs.readText(profile.htmlPath) ?? '';
    const { base, attribution } = this.options;
    const refreshRuntime = this.refreshEnabled() ? (await this.packageCdn()).urlFor('react-refresh', '/runtime') : undefined;
    return reply(200, 'text/html; charset=utf-8', transformHtml(html, { base, entry: profile.entry, attribution, scripts: this.previewScripts, refreshRuntime, nonce: this.options.previewNonce, forwardConsoleErrors: forwardsConsoleErrors(profile) }));
  }

  /** The declared packages the app runs (package.json `dependencies`, plus the framework pin groups' members), not its tooling. */
  private runtimeRoots(dependencies: Record<string, string>): string[] {
    const runtime = new Set(readRuntimeDependencyNames(this.fs));
    return Object.keys(dependencies).filter((name) => runtime.has(name));
  }

  private packageCdn(): Promise<PackageCdn> {
    const config = this.projectConfig();
    // One CDN per project, built once: with Fast Refresh, `react-refresh` is pinned to an exact version on it (its own range when the project declares one), so the runtime's URL is immutable and cacheable.
    const factory = withPinnedDependencies(this.options.cdn ?? esmShCdnFactory, this.refreshEnabled() ? refreshRuntimePins(config.dependencies) : {});
    return (this.cdn ??= Promise.resolve(factory(config.dependencies, { dev: true, roots: this.runtimeRoots(config.dependencies) })));
  }

  /** The compile context for one response; `dependencies` collects the local files it reads. */
  private async context(dependencies: Set<string>): Promise<DevStyleContext> {
    const { fs } = this;
    const { transformer, base } = this.options;
    const config = this.projectConfig();
    this.styleImports ??= createStyleImportHost({ fs, dependencies: config.dependencies, ...this.options.styleImports });
    return {
      fs,
      config,
      cdn: await this.packageCdn(),
      transformer,
      base,
      components: this.options.components ?? noComponentCompilers,
      profile: this.profile(),
      styles: { fs, dependencies: config.dependencies, styles: this.options.styles ?? noStyleCompilers, imports: this.styleImports },
      track: (path) => dependencies.add(path),
      stampOf: (path) => this.graph.stampOf(path),
    };
  }

  private onChange(change: FsChange): void {
    if (!isStructuralChange(change)) {
      this.evict(change.path);
      for (const dependent of this.graph.dependents(change.path)) this.evict(dependent);
      return;
    }
    this.cache.clear();
    this.graph.clear();
    this.config = undefined;
    this.cdn = undefined;
    this.styleImports = undefined;
    this.profileCache = undefined;
  }
}
