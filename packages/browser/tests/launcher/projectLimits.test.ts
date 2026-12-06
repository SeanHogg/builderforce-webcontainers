/** The launcher's project caps: the per-file cap admits generated catalogs (`de.json` ~2.2 MB). */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PROJECT_LIMITS } from '../../src/launcher/protocol.js';
import { readProjectTree } from '../../src/launcher/server/projectFiles.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('PROJECT_LIMITS', () => {
  it('keeps the documented caps', () => {
    expect(PROJECT_LIMITS).toEqual({ maxFiles: 30_000, maxFileBytes: 8 * 1024 * 1024, maxTotalBytes: 200 * 1024 * 1024 });
  });

  it('regression: a 2.2 MB generated catalog is loaded, not skipped as over the per-file cap', async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'bfwc-limits-')));
    roots.push(root);
    writeFileSync(join(root, 'de.json'), JSON.stringify({ text: 'x'.repeat(2_300_000) }));
    writeFileSync(join(root, 'huge.json'), JSON.stringify({ text: 'x'.repeat(PROJECT_LIMITS.maxFileBytes) }));
    const tree = await readProjectTree(root);
    expect(Object.keys(tree.files)).toEqual(['de.json']);
    expect(tree.skipped).toEqual(['huge.json']);
  });
});
