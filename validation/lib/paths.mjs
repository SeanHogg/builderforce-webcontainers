// The ONE owner of where the repo, its built packages and the validation folder are. `BFWC_REPO_ROOT` overrides the
// location derived from this file, because the dev console runs these libs from a bundle in `validation/.build/`, where
// `import.meta.url` no longer points into `validation/lib/` (validation/dev.mjs sets it).
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = process.env.BFWC_REPO_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const VALIDATION_DIR = join(REPO_ROOT, 'validation');
export const BROWSER_PKG = join(REPO_ROOT, 'packages', 'browser');
export const CORE_PKG = join(REPO_ROOT, 'packages', 'core');
export const DIST = join(BROWSER_PKG, 'dist');
export const CORE_DIST = join(CORE_PKG, 'dist');
export const BUILD_DIR = join(VALIDATION_DIR, '.build');
