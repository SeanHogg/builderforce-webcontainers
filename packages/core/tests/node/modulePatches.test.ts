import { describe, expect, it } from 'vitest';
import { createModuleSystem } from '../../src/node/loader.js';
import { modulePatches, registerModulePatch, type ModulePatchRegistry } from '../../src/node/modulePatches.js';
import { VirtualFileSystem } from '../../src/vfs.js';

function system(files: Record<string, string>, patches: ModulePatchRegistry, syncSpawn = false) {
  const fs = new VirtualFileSystem();
  fs.writeTree(files);
  return createModuleSystem({ fs, isBuiltin: () => false, builtin: () => ({}), globals: {}, patches, syncSpawn });
}

const pkg = (name: string) => ({
  [`/node_modules/${name}/package.json`]: JSON.stringify({ name, main: 'lib/main.js' }),
  [`/node_modules/${name}/lib/main.js`]: 'module.exports = { value: 1 };',
  [`/node_modules/${name}/lib/other.js`]: 'module.exports = { other: true };',
});

describe('module patches', () => {
  it('applies a registered patch once, to the main entry, and caches the result', () => {
    const calls: unknown[] = [];
    const patches: ModulePatchRegistry = new Map();
    registerModulePatch('demo', (exports, ctx) => (calls.push(ctx), { ...exports, patched: true }), patches);
    const modules = system({ ...pkg('demo'), '/index.js': '' }, patches, true);
    const parent = new modules.Module('/index.js');
    const first = modules.Module._load('demo', parent);
    const second = modules.Module._load('demo', parent);
    expect(first).toEqual({ value: 1, patched: true });
    expect(second).toBe(first);
    expect(calls).toEqual([{ packageName: 'demo', syncSpawn: true, env: {} }]);
  });

  it('leaves a registered package\'s other files and unregistered packages untouched', () => {
    const patches: ModulePatchRegistry = new Map();
    registerModulePatch('demo', () => ({ replaced: true }), patches);
    const modules = system({ ...pkg('demo'), ...pkg('plain'), '/index.js': '' }, patches);
    const parent = new modules.Module('/index.js');
    expect(modules.Module._load('demo/lib/other.js', parent)).toEqual({ other: true });
    expect(modules.Module._load('plain', parent)).toEqual({ value: 1 });
  });

  it('registers esbuild and esbuild-wasm by default', () => {
    expect(modulePatches.has('esbuild')).toBe(true);
    expect(modulePatches.has('esbuild-wasm')).toBe(true);
  });
});
