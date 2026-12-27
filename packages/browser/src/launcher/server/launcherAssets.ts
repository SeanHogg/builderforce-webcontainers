/**
 * What the launcher serves from this package's build: the preview origin's files
 * (`dist/assets.js` — the service worker, the relay page and the process Workers,
 * exactly what an embedder's preview host serves) and the launcher page
 * (`dist/launcher/{index.html,page.js,chunks/,launcher.css}`).
 *
 * Found beside this module once built (`dist/launcher/server/` → `dist/`), or — run
 * from source, as the tests do — in the package's `dist/` (`src/launcher/server/` →
 * `../../../dist/`). `distDir` overrides both.
 */
import { access, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { PreviewScript } from './previewHeaders.js';

export interface LauncherAssets {
  relayHtml: string;
  scripts: Readonly<Record<PreviewScript, string>>;
  /** The launcher page's files by name under `/launcher/`, including generated module chunks. */
  page: Readonly<Record<string, string | Buffer>>;
}

/** One page file: its content type, and whether it is read as bytes (a binary file) rather than utf8 text. */
export interface PageFile {
  type: string;
  binary?: boolean;
  /**
   * The launcher still loads without it: a `distDir` written for an older release (an IDE's copied
   * launcher, a pinned asset folder) lacks files added since, and a cosmetic file must not stop the
   * launcher. A missing optional file is simply absent from `page` and its route answers 404.
   */
  optional?: boolean;
}

/** The page's files and how each is read and served. */
export const PAGE_FILES: Readonly<Record<string, PageFile>> = {
  'index.html': { type: 'text/html; charset=utf-8' },
  'page.js': { type: 'text/javascript; charset=utf-8' },
  'launcher.css': { type: 'text/css; charset=utf-8' },
  'brand-mark.png': { type: 'image/png', binary: true, optional: true },
};

interface AssetsModule {
  serviceWorkerSource: string;
  relayHtml: string;
  processWorkerSource: string;
  pythonWorkerSource: string;
  phpWorkerSource: string;
  dotnetWorkerSource: string;
  rustWorkerSource: string;
}

/** The package's `dist/` directory, or undefined when it has not been built. */
async function findDistDir(): Promise<string | undefined> {
  const candidates = [new URL('../../', import.meta.url), new URL('../../../dist/', import.meta.url)].map((url) => fileURLToPath(url));
  const found = await Promise.all(candidates.map((dir) =>
    Promise.all([access(join(dir, 'assets.js')), access(join(dir, 'launcher', 'page.js'))]).then(() => dir, () => undefined),
  ));
  return found.find((dir) => dir !== undefined);
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

async function readPage(dir: string): Promise<LauncherAssets['page']> {
  const page: Record<string, string | Buffer> = {};
  const assets = Object.entries(PAGE_FILES).map(async ([name, file]) => {
    try {
      page[name] = await readFile(join(dir, name), file.binary ? undefined : 'utf8');
    } catch (error) {
      if (!file.optional || !missing(error)) throw error;
    }
  });
  // Older launchers are a single page.js. Only expose generated modules,
  // never the server code or source maps beside the launcher.
  const chunks = join(dir, 'chunks');
  const modules = readdir(chunks, { withFileTypes: true }).catch((error) => {
    if (missing(error)) return [];
    throw error;
  }).then((entries) => Promise.all(entries.map(async (file) => {
    if (!file.isFile() || !/^[A-Z0-9]{8}\.js$/.test(file.name)) return;
    page[`chunks/${file.name}`] = await readFile(join(chunks, file.name));
  })));
  await Promise.all([...assets, modules]);
  return page;
}

/** Load every file the launcher serves. Throws, naming the build step, when the package is not built. */
export async function loadLauncherAssets(distDir?: string): Promise<LauncherAssets> {
  const dir = distDir ?? await findDistDir();
  if (!dir) throw new Error('The launcher needs the built package (dist/assets.js and dist/launcher/page.js): run `npm run build` in packages/browser.');
  const [assets, page] = await Promise.all([
    import(pathToFileURL(join(dir, 'assets.js')).href) as Promise<AssetsModule>,
    readPage(join(dir, 'launcher')),
  ]);
  return {
    relayHtml: assets.relayHtml,
    scripts: {
      'sw.js': assets.serviceWorkerSource,
      'process-worker.js': assets.processWorkerSource,
      'python-worker.js': assets.pythonWorkerSource,
      'php-worker.js': assets.phpWorkerSource,
      'dotnet-worker.js': assets.dotnetWorkerSource,
      'rust-worker.js': assets.rustWorkerSource,
    },
    page,
  };
}
