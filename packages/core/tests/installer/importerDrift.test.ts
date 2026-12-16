/** --frozen-lockfile's check of a project's package.json against its importer block. */
import { describe, expect, it } from 'vitest';
import { importerDrift, overriddenName } from '../../src/installer/importerDrift.js';
import type { PnpmImporter } from '../../src/installer/pnpmLock.js';

const block = (dependencies: Record<string, string> = {}, devDependencies: Record<string, string> = {}): PnpmImporter => ({
  versions: new Map(),
  links: new Map(),
  specifiers: { dependencies, devDependencies, optionalDependencies: {} },
});

describe('importerDrift', () => {
  it('is empty when every field declares exactly what was locked', () => {
    expect(importerDrift('api', { dependencies: { zod: '^3' }, devDependencies: { vitest: '^4' } }, block({ zod: '^3' }, { vitest: '^4' }))).toEqual([]);
  });

  it('names a changed specifier, a dependency the lock lacks, and one the lock still has', () => {
    expect(importerDrift('api', { dependencies: { zod: '^4', hono: '^4' } }, block({ zod: '^3', lodash: '^4' }))).toEqual([
      'api: dependencies.zod is "^4" in package.json but "^3" in pnpm-lock.yaml',
      'api: dependencies.hono ("^4") is not in pnpm-lock.yaml',
      'api: dependencies.lodash is in pnpm-lock.yaml but not in package.json',
    ]);
  });

  it('compares field by field: a dependency moved to devDependencies is drift', () => {
    expect(importerDrift('web', { devDependencies: { zod: '^3' } }, block({ zod: '^3' }))).toHaveLength(2);
  });

  it('accepts the spec an override locked a direct dependency with', () => {
    const pkg = { dependencies: { brain: '^2026.10.98', vite: '^8.0.0' } };
    const overrides = { brain: 'workspace:*', 'vite@>=8 <8.3.3': '^8.3.3', 'parent>other': '1.0.0' };
    expect(importerDrift('agent', pkg, block({ brain: 'workspace:*', vite: '^8.3.3' }), overrides)).toEqual([]);
    expect(importerDrift('agent', pkg, block({ brain: 'workspace:^', vite: '^8.3.3' }), overrides)).toEqual(['agent: dependencies.brain is "^2026.10.98" in package.json but "workspace:^" in pnpm-lock.yaml']);
  });

  it('regression: a range selector is not split at its ">": vite@>=8 <8.3.3 overrides vite', () => {
    const lock = block({ vite: '^8.3.3' });
    expect(importerDrift('frontend', { dependencies: { vite: '^8.1.6' } }, lock, { 'vite@>=8 <8.3.3': '^8.3.3' })).toEqual([]);
  });

  it('reads override selector names as pnpm does', () => {
    expect(overriddenName('vite@>=8 <8.3.3')).toBe('vite');
    expect(overriddenName('tsdown>rolldown')).toBe('rolldown');
    expect(overriddenName('@s/x@>=1 <2')).toBe('@s/x');
    expect(overriddenName('a@1>@s/b@2')).toBe('@s/b');
    expect(overriddenName('zod')).toBe('zod');
  });

  it('regression: with autoInstallPeers (the default) an undeclared peer is compared as a dependency', () => {
    const pkg = { dependencies: { zod: '^3' }, peerDependencies: { react: '^18', zod: '^3' } };
    expect(importerDrift('ui', pkg, block({ zod: '^3', react: '^18' }))).toEqual([]);
    expect(importerDrift('ui', pkg, block({ zod: '^3' }))).toEqual(['ui: dependencies.react ("^18") is not in pnpm-lock.yaml']);
    // A peer also declared as a devDependency stays a devDependency.
    expect(importerDrift('ui', { devDependencies: { react: '^18' }, peerDependencies: { react: '^18' } }, block({}, { react: '^18' }))).toEqual([]);
  });

  it('without autoInstallPeers a peer is not part of the comparison', () => {
    const pkg = { dependencies: { zod: '^3' }, peerDependencies: { react: '^18' } };
    expect(importerDrift('ui', pkg, block({ zod: '^3' }), {}, false)).toEqual([]);
  });

  it('a project missing from the lock drifts only when it declares dependencies', () => {
    expect(importerDrift('new', { dependencies: { zod: '^3' } }, undefined)).toEqual(['new: the project is not in pnpm-lock.yaml']);
    expect(importerDrift('.', { name: 'root' }, undefined)).toEqual([]);
  });
});
