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
import { mapLimit } from '../../shared/mapLimit.js';
import { READ_CONCURRENCY } from './projectPaths.js';
import type { PreviewScript } from './previewHeaders.js';

export interface LauncherAssets {
  relayHtml: string;
  scripts: Readonly<Record<PreviewScript, string>>;
  /** The container Worker, served on the host page's origin only; absent from a `distDir` older than containers. */
  containerWorker?: string;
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
  containerWorkerSource?: string;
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
  const readAsset = async ([name, file]: [string, PageFile]) => {
    try {
      page[name] = await readFile(join(dir, name), file.binary ? undefined : 'utf8');
    } catch (error) {
      if (!file.optional || !missing(error)) throw error;
    }
  };
  async function readModules() {
    // A launcher from before code splitting has no chunks directory.
    const chunks = join(dir, 'chunks');
    const entries = await readdir(chunks, { withFileTypes: true }).catch((error) => {
      if (missing(error)) return [];
      throw error;
    });
    const modules = entries.filter((file) => file.isFile() && /^[A-Z0-9]{8}\.js$/.test(file.name));
    await mapLimit(modules, READ_CONCURRENCY, async ({ name }) => {
      page['chunks/' + name] = await readFile(join(chunks, name));
    });
  }
  await Promise.all([mapLimit(Object.entries(PAGE_FILES), READ_CONCURRENCY, readAsset), readModules()]);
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
    ...(assets.containerWorkerSource !== undefined ? { containerWorker: assets.containerWorkerSource } : {}),
    page,
  };
}
