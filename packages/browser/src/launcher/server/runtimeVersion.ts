/** Which builderforce-webcontainers build serves a launch: this package's own `version`, shown in the page header and in "Copy diagnostics". */
import { readFile } from 'node:fs/promises';

let cached: Promise<string> | undefined;

/**
 * The package's version, read once. `../../../package.json` is `packages/browser/package.json`
 * from both `src/launcher/server/` and `dist/launcher/server/`.
 */
export function readRuntimeVersion(): Promise<string> {
  return cached ??= loadVersion();
}

async function loadVersion(): Promise<string> {
  try {
    const version = (JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8')) as { version?: unknown }).version;
    return typeof version === 'string' && version ? version : 'unknown';
  } catch {
    // Display-only: a missing or unreadable package.json must never stop a launch, so it reads as "unknown".
    return 'unknown';
  }
}
