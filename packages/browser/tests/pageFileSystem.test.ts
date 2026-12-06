/** The page's file system keeps text off the JS heap (pageFileSystem.ts). */
import { describe, expect, it } from 'vitest';
import { createPageFileSystem } from '../src/pageFileSystem.js';

describe('createPageFileSystem', () => {
  it('regression: the page stores installed text as bytes, not strings, and reads it back unchanged', () => {
    const fs = createPageFileSystem();
    fs.writeFile('/app/node_modules/pkg/index.js', 'module.exports = 1;');
    fs.seed([['/app/node_modules/pkg/package.json', '{"name":"pkg"}']]);
    expect(fs.heldContent().stringChars).toBe(0);
    expect(fs.readFile('/app/node_modules/pkg/index.js')).toBe('module.exports = 1;');
    expect(fs.readText('/app/node_modules/pkg/package.json')).toBe('{"name":"pkg"}');
  });
});
