/**
 * Manifest v1's host-side fields (additive, still `version: 1`): `setup`, `startPage`, `egress`,
 * `cdnPins` and `ingress.proxies` — their shape checks and readers — plus the diagnostics-folder
 * default and the pinned package CDN.
 */
import { describe, expect, it } from 'vitest';
import { esmShCdnFactory, withPinnedDependencies, type PackageCdnFactory } from '../../src/index.js';
import {
  APP_MANIFEST_SCHEMA_V1, cdnPinsOf, ingressProxiesOf, ingressTargetUrl, isIngressProxyPath, parseCdnPin, parseManifest, setupCommandOf, validateManifest, workspacePathOf,
  WORKSPACE_PATH_DEFAULTS,
} from '../../src/manifest/index.js';
import type { AppManifest } from '../../src/manifest/index.js';

const base = { version: 1, services: { web: { runtime: 'node', command: 'node server.js', port: 3000 } } };
const manifest = (extra: Record<string, unknown>) => ({ ...base, ...extra }) as unknown as AppManifest;
const paths = (extra: Record<string, unknown>) => validateManifest(manifest(extra)).map((issue) => issue.path);

describe('host-side manifest fields', () => {
  it('a manifest that uses all of them is valid and stays version 1', () => {
    const text = JSON.stringify({
      ...base,
      setup: ['npm install', 'npm run build'],
      startPage: '/mock.html',
      egress: ['https://api.example.com'],
      cdnPins: ['react@^18.3.0', '@scope/pkg@~1.2.0'],
      ingress: { proxies: [{ path: '/api', target: 'http://127.0.0.1:4000' }] },
    });
    const parsed = parseManifest(text);
    expect(parsed.issues).toEqual([]);
    expect(parsed.manifest?.version).toBe(1);
  });

  it('regression: ingress routes alone, and the error for an ingress with neither routes nor proxies, are unchanged', () => {
    expect(paths({ ingress: { routes: [{ path: '/', service: 'web' }] } })).toEqual([]);
    expect(validateManifest(manifest({ ingress: {} }))[0]).toMatchObject({ code: 'invalid-value', path: 'ingress', detail: 'Expected { "routes": [...] }.' });
  });

  it('flags a bad setup list, an unreadable command line, a bad start page, bad egress and bad pins', () => {
    expect(paths({ setup: 'npm install' })).toEqual(['setup']);
    expect(paths({ setup: ['ok', 'echo "open'] })).toEqual(['setup.1']);
    expect(paths({ startPage: 'mock.html' })).toEqual(['startPage']);
    expect(paths({ startPage: '/a/b.html' })).toEqual(['startPage']);
    expect(paths({ egress: [1] })).toEqual(['egress']);
    expect(paths({ cdnPins: ['react', 'react@file:../x', '@x'] })).toEqual(['cdnPins.0', 'cdnPins.1', 'cdnPins.2']);
  });

  it('flags a proxy with a bad or reserved path, a bad target, or a duplicate path', () => {
    const proxies = [
      { path: '/__bf/x', target: 'http://127.0.0.1:1' },
      { path: '/ok', target: 'ftp://127.0.0.1' },
      { path: '/ok2', target: 'http://user:pw@127.0.0.1' },
      { path: '/dup', target: 'http://127.0.0.1:1' },
      { path: '/dup/', target: 'http://127.0.0.1:2' },
    ];
    expect(paths({ ingress: { proxies } })).toEqual(['ingress.proxies.0.path', 'ingress.proxies.1.target', 'ingress.proxies.2.target', 'ingress.proxies.4.path']);
    expect(paths({ ingress: { proxies: 'x' } })).toEqual(['ingress.proxies']);
  });

  it('parseCdnPin / cdnPinsOf: scoped names, registry ranges only, bad pins left out', () => {
    expect(parseCdnPin('react@^18.3.0')).toEqual({ name: 'react', range: '^18.3.0' });
    expect(parseCdnPin('@scope/pkg@1.2.3')).toEqual({ name: '@scope/pkg', range: '1.2.3' });
    expect(parseCdnPin('react')).toBeUndefined();
    expect(parseCdnPin('react@workspace:*')).toBeUndefined();
    expect(cdnPinsOf(['react@^18', 'bad', 'vue@3.4.0'])).toEqual({ react: '^18', vue: '3.4.0' });
    expect(cdnPinsOf(undefined)).toEqual({});
  });

  it('setupCommandOf: plain words, a shell line through bfsh, unreadable is undefined', () => {
    expect(setupCommandOf('npm run build -- --flag')).toEqual({ command: 'npm', args: ['run', 'build', '--', '--flag'] });
    expect(setupCommandOf('a && b')).toEqual({ command: 'bfsh', args: ['-c', 'a && b'] });
    expect(setupCommandOf('echo "open')).toBeUndefined();
  });

  it('proxy path and target readers', () => {
    expect(isIngressProxyPath('/api')).toBe(true);
    for (const path of ['/', 'api', '/__bf', '/__bfwc/x', '/a/../b', '/a?x', '/a\\b']) expect(isIngressProxyPath(path), path).toBe(false);
    expect(ingressTargetUrl('http://127.0.0.1:4000/base')?.pathname).toBe('/base');
    for (const target of ['ftp://x', 'http://u:p@x', 'http://x?q=1', 'http://x#f', 'nope', 5]) expect(ingressTargetUrl(target), String(target)).toBeNull();
    expect(ingressProxiesOf(manifest({ ingress: { proxies: [{ path: '/a', target: 'http://127.0.0.1:1' }, { path: '/', target: 'http://x' }] } }))).toEqual([{ path: '/a', target: 'http://127.0.0.1:1' }]);
  });

  it('the published schema describes every new field', () => {
    const properties = APP_MANIFEST_SCHEMA_V1.properties as Record<string, unknown>;
    for (const key of ['setup', 'startPage', 'egress', 'cdnPins', 'ingress']) expect(properties[key], key).toBeDefined();
    const ingress = (APP_MANIFEST_SCHEMA_V1.$defs as unknown as Record<string, { properties: Record<string, unknown> }>).ingress!;
    expect(Object.keys(ingress.properties)).toEqual(['routes', 'proxies']);
  });
});

describe('workspacePathOf', () => {
  it('the manifest’s usable override, else the default', () => {
    expect(workspacePathOf({ diagnostics: 'out/diag' }, 'diagnostics')).toBe('out/diag');
    expect(workspacePathOf({ diagnostics: '../x' }, 'diagnostics')).toBe(WORKSPACE_PATH_DEFAULTS.diagnostics);
    expect(workspacePathOf(undefined, 'logs')).toBe('.builderforce/logs');
    expect(WORKSPACE_PATH_DEFAULTS).toEqual({ methodology: '.builderforce/methodology', logs: '.builderforce/logs', diagnostics: '.builderforce/diagnostics' });
  });
});

describe('withPinnedDependencies', () => {
  it('lays pins over the project’s ranges and keeps the factory’s origins', async () => {
    const seen: Array<Record<string, string>> = [];
    const factory: PackageCdnFactory = Object.assign(
      async (dependencies: Record<string, string>) => {
        seen.push(dependencies);
        return { urlFor: () => '' };
      },
      { origins: ['https://cdn.example.com'] as readonly string[] },
    );
    const pinned = withPinnedDependencies(factory, { react: '^18.3.0', extra: '1.0.0' });
    await pinned({ react: '^17.0.0', vue: '3.0.0' }, { dev: true });
    expect(seen).toEqual([{ react: '^18.3.0', vue: '3.0.0', extra: '1.0.0' }]);
    expect(pinned.origins).toEqual(['https://cdn.example.com']);
  });

  it('regression: no pins returns the factory itself (the default CDN is unchanged)', () => {
    expect(withPinnedDependencies(esmShCdnFactory, {})).toBe(esmShCdnFactory);
    expect(withPinnedDependencies(esmShCdnFactory, { react: '18.0.0' }).origins).toEqual(esmShCdnFactory.origins);
  });
});
