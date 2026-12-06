/**
 * A bundle of megabytes with tens of thousands of reads of imported names: the api Worker's 21 MB bundle. The edits used to
 * be spliced into the source one at a time, a copy of the whole source per edit, and its process never got past loading.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { esmReady, esmToCjs } from '../../src/node/esm.js';

beforeAll(async () => {
  await esmReady;
});

describe('esmToCjs on a large module', () => {
  it('regression: 40,000 reads of an imported name in a 4 MB module convert in linear time', () => {
    const body = Array.from({ length: 40_000 }, (_, i) => `const v${i} = helper(${i}); // ${'x'.repeat(75)}`).join('\n');
    const source = `import { helper } from './helper.js';\n${body}\nexport const last = v39999;\n`;
    expect(source.length).toBeGreaterThan(4_000_000);
    const started = performance.now();
    const code = esmToCjs(source);
    const elapsed = performance.now() - started;
    expect(elapsed).toBeLessThan(5_000);
    expect(code).not.toMatch(/\bhelper\(/);
    expect(code.match(/\(39999\)/g)).toHaveLength(1);
  });
});
