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
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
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
export function findDistDir(): string | undefined {
  const candidates = [new URL('../../', import.meta.url), new URL('../../../dist/', import.meta.url)].map((url) => fileURLToPath(url));
  return candidates.find((dir) => existsSync(join(dir, 'assets.js')) && existsSync(join(dir, 'launcher', 'page.js')));
}

/** Load every file the launcher serves. Throws, naming the build step, when the package is not built. */
export async function loadLauncherAssets(distDir: string | undefined = findDistDir()): Promise<LauncherAssets> {
  if (!distDir) throw new Error('The launcher needs the built package (dist/assets.js and dist/launcher/page.js): run `npm run build` in packages/browser.');
  const assets = (await import(pathToFileURL(join(distDir, 'assets.js')).href)) as AssetsModule;
  const page: Record<string, string | Buffer> = {};
  for (const [name, file] of Object.entries(PAGE_FILES)) {
    const path = join(distDir, 'launcher', name);
    if (file.optional && !existsSync(path)) continue;
    page[name] = file.binary ? await readFile(path) : await readFile(path, 'utf8');
  }
  // Older launchers are a single page.js. Only expose generated modules,
  // never the server code or source maps beside the launcher.
  const chunks = join(distDir, 'launcher', 'chunks');
  if (existsSync(chunks)) {
    for (const file of await readdir(chunks, { withFileTypes: true })) {
      if (file.isFile() && /^[A-Z0-9]{8}\.js$/.test(file.name)) {
        // Serve the same bytes on each request without re-encoding the module.
        page[`chunks/${file.name}`] = await readFile(join(chunks, file.name));
      }
    }
  }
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
