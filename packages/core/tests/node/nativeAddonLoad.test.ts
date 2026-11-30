import { describe, expect, it } from 'vitest';
import { runNode } from './helpers.js';

describe('loader: native addons', () => {
  it('regression: requiring a .node file throws the package-specific error with ERR_DLOPEN_FAILED', async () => {
    const { output, code } = await runNode({
      'node_modules/sharp/build/sharp.node': '',
      'index.js': 'try { require("./node_modules/sharp/build/sharp.node") } catch (e) { console.log(e.code); console.log(e.name); console.log(e.message) }',
    });
    expect(code).toBe(0);
    expect(output).toContain('ERR_DLOPEN_FAILED');
    expect(output).toContain('NativeAddonError');
    expect(output).toContain('sharp needs a native addon');
    expect(output).toContain('OffscreenCanvas');
  });
});
