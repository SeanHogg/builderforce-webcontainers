/** `require('buffer')` has what Node 20's has for Web files: `Blob` and `File`. */
import { describe, expect, it } from 'vitest';
import { createBufferModule } from '../../src/node/buffer.js';
import { runNode } from './helpers.js';

describe('buffer: File', () => {
  it('exports the platform File beside Blob', () => {
    const buffer = createBufferModule();
    expect(buffer.File).toBe(globalThis.File);
    expect(buffer.Blob).toBe(globalThis.Blob);
  });

  it('regression: require("buffer").File is a constructor (Next.js middleware\'s Edge runtime failed "Attempt to export a nullable value for File" without it)', async () => {
    const { output, code } = await runNode({ 'index.js': `const { File } = require('buffer'); const file = new File(['hi'], 'a.txt', { type: 'text/plain' }); console.log(typeof File, file.name, file.size, file.type);` });
    expect(output).toBe('function a.txt 2 text/plain\n');
    expect(code).toBe(0);
  });
});
