import { resolve } from 'node:path';

/**
 * Absolute path of a file under packages/browser. Tests that run under jsdom cannot use
 * `fileURLToPath(import.meta.url)` (the URL is not a file: URL), and vitest runs with the package as its cwd.
 */
export function packagePath(...segments: string[]): string {
  return resolve(process.cwd(), ...segments);
}
