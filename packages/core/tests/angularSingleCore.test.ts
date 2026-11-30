import { describe, expect, it } from 'vitest';
import { createEsmShCdn, type PackageDependencyFields } from '../src/packageCdn.js';
import { applyPinGroups } from '../src/pinGroups.js';

const V = '20.3.0';
const manifests: Record<string, PackageDependencyFields> = {
  '@angular/core': { peerDependencies: { rxjs: '^6.5.3 || ^7.4.0', 'zone.js': '~0.15.0' }, dependencies: { tslib: '^2.3.0' } },
  '@angular/common': { peerDependencies: { '@angular/core': V, rxjs: '^6.5.3 || ^7.4.0' }, dependencies: { tslib: '^2.3.0' } },
  '@angular/compiler': { dependencies: { tslib: '^2.3.0' } },
  '@angular/platform-browser': { peerDependencies: { '@angular/core': V, '@angular/common': V, '@angular/animations': V }, dependencies: { tslib: '^2.3.0' } },
  rxjs: { dependencies: { tslib: '^2.1.0' } },
  tslib: {},
  'zone.js': {},
};
const declared = { '@angular/core': V, '@angular/common': V, '@angular/compiler': V, '@angular/platform-browser': V, rxjs: '7.8.1', tslib: '2.8.1', 'zone.js': '0.15.1' };

const depsOf = (url: string): string[] => {
  const raw = new URL(url).searchParams.get('deps');
  return raw ? raw.split(',') : [];
};

/** What esm.sh does with a package's `deps=`: the linked package keeps only the pins it imports itself. */
const linkedDeps = (deps: string[], name: string) =>
  deps.filter((d) => {
    const other = d.slice(0, d.lastIndexOf('@'));
    const m = manifests[name];
    return !!m && [m.dependencies, m.peerDependencies].some((f) => !!f && other in f);
  });

describe('Angular loads ONE @angular/core', () => {
  const cdn = createEsmShCdn({ dependencies: applyPinGroups(declared), manifests });
  const appCore = depsOf(cdn.urlFor('@angular/core', ''));

  it('regression: every @angular/* package that links core keys the same core build as the app', () => {
    for (const name of ['@angular/common', '@angular/platform-browser']) {
      expect(linkedDeps(depsOf(cdn.urlFor(name, '')), '@angular/core').sort(), name).toEqual([...appCore].sort());
    }
  });

  it('regression: platform-browser pins rxjs and tslib, which key core, though it does not import rxjs', () => {
    const deps = depsOf(cdn.urlFor('@angular/platform-browser', '')).join(',');
    expect(deps).toContain('rxjs@7.8.1');
    expect(deps).toContain('tslib@2.8.1');
    expect(deps).toContain('@angular/core@' + V);
  });

  it('subpaths of one package share its pins', () => {
    expect(depsOf(cdn.urlFor('@angular/core', '/rxjs-interop'))).toEqual(appCore);
  });
});
