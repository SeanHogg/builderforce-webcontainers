/** The version the launcher reports for itself: this package's own package.json. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { packagePath } from './sourcePath.js';
import { readRuntimeVersion } from '../../src/launcher/server/runtimeVersion.js';

describe('readRuntimeVersion', () => {
  const pkg = JSON.parse(readFileSync(join(packagePath(), 'package.json'), 'utf8')) as { name: string; version: string };

  it('returns the version in packages/browser/package.json', async () => {
    expect(await readRuntimeVersion()).toBe(pkg.version);
  });

  it('is memoised: the same promise on every call', () => {
    expect(readRuntimeVersion()).toBe(readRuntimeVersion());
  });
});
