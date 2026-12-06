/** Package manifests are parsed once per version of the file, not once per resolution. */
import { describe, expect, it, vi } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { IMPORT_CONDITIONS, resolveNodeModule } from '../../src/node/resolve.js';

const options = { conditions: [...IMPORT_CONDITIONS], isBuiltin: () => false };

function project(): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  fs.writeFile('/app/package.json', JSON.stringify({ name: 'app' }));
  fs.writeFile('/app/node_modules/dep/package.json', JSON.stringify({ name: 'dep', exports: { '.': './a.js' } }));
  fs.writeFile('/app/node_modules/dep/a.js', 'export {};');
  fs.writeFile('/app/node_modules/dep/b.js', 'export {};');
  return fs;
}

describe('resolveNodeModule package manifests', () => {
  it('regression: resolving the same package many times reads its package.json once', () => {
    const fs = project();
    const readText = vi.spyOn(fs, 'readText');
    for (let i = 0; i < 50; i++) expect(resolveNodeModule(fs, 'dep', '/app/src', options)).toEqual({ path: '/app/node_modules/dep/a.js' });
    const manifestReads = readText.mock.calls.filter(([path]) => path.endsWith('/package.json'));
    // The importer's scope (/app/package.json) and the package's own: each once.
    expect(manifestReads.map(([path]) => path).sort()).toEqual(['/app/node_modules/dep/package.json', '/app/package.json']);
  });

  it('a rewritten package.json is read again', () => {
    const fs = project();
    expect(resolveNodeModule(fs, 'dep', '/app/src', options)).toEqual({ path: '/app/node_modules/dep/a.js' });
    fs.writeFile('/app/node_modules/dep/package.json', JSON.stringify({ name: 'dep', exports: { '.': './b.js' } }));
    expect(resolveNodeModule(fs, 'dep', '/app/src', options)).toEqual({ path: '/app/node_modules/dep/b.js' });
  });

  it('a removed package is no longer found', () => {
    const fs = project();
    expect(resolveNodeModule(fs, 'dep', '/app/src', options)).toEqual({ path: '/app/node_modules/dep/a.js' });
    fs.rm('/app/node_modules/dep');
    expect(() => resolveNodeModule(fs, 'dep', '/app/src', options)).toThrow(/Cannot find module 'dep'/);
  });
});
