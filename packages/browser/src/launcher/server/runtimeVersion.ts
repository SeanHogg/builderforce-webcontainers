/** Which builderforce-webcontainers build serves a launch: this package's own `version`, shown in the page header and in "Copy diagnostics". */
import { readFileSync } from 'node:fs';

let cached: string | undefined;

/**
 * The package's version, read once. `../../../package.json` is `packages/browser/package.json`
 * from both `src/launcher/server/` and `dist/launcher/server/`.
 */
export function readRuntimeVersion(): string {
  if (cached !== undefined) return cached;
  try {
    const version = (JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version?: unknown }).version;
    cached = typeof version === 'string' && version ? version : 'unknown';
  } catch {
    // Display-only: a missing or unreadable package.json must never stop a launch, so it reads as "unknown".
    cached = 'unknown';
  }
  return cached;
}
