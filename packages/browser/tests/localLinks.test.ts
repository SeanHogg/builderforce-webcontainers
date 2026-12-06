/** `localLinkTargets`: the one reading of `link:` / `file:` specs the launcher server and the page's views share. */
import { describe, expect, it } from 'vitest';
import { localLinkTargets, MAX_LINKED_PACKAGES, MAX_MANIFEST_BYTES, normalizeRoot, readCappedManifest } from '../src/shared/localLinks.js';

describe('localLinkTargets', () => {
  it('resolves link: and file: specs against an absolute directory, in field order', () => {
    const manifest = { devDependencies: { d: 'file:../d' }, dependencies: { a: 'link:../packages/a', b: 'file:./vendor/b', react: '^19' } };
    expect(localLinkTargets(manifest, '/home/project/frontend')).toEqual(['/home/project/packages/a', '/home/project/frontend/vendor/b', '/home/project/d']);
  });

  it('resolves against a project-relative directory (\'\' is the project root)', () => {
    expect(localLinkTargets({ dependencies: { a: 'link:../packages/a', b: 'link:sub/b' } }, 'frontend')).toEqual(['packages/a', 'frontend/sub/b']);
    expect(localLinkTargets({ dependencies: { a: 'link:packages/a' } }, '')).toEqual(['packages/a']);
  });

  it('drops tarballs, workspace: and registry specs, absolute paths, non-strings and non-objects', () => {
    const manifest = { dependencies: { t: 'file:../x.tgz', u: 'link:../x.tar.gz', w: 'workspace:*', r: '1.0.0', abs: 'link:/etc', win: 'link:C:\\x', unc: 'file:\\\\host\\s', n: 3, ok: 'link:../ok' } };
    expect(localLinkTargets(manifest, 'frontend')).toEqual(['ok']);
    for (const bad of [null, undefined, 'x', 3, [], { dependencies: 'x' }, { dependencies: null }]) expect(localLinkTargets(bad, 'a')).toEqual([]);
  });

  it('drops a link that climbs above a relative root, and one that points back at the directory itself', () => {
    expect(localLinkTargets({ dependencies: { up: 'link:../../x', self: 'link:.', self2: 'link:../frontend' } }, 'frontend')).toEqual([]);
    expect(localLinkTargets({ dependencies: { self: 'link:.' } }, '/p/a')).toEqual([]);
  });

  it('never climbs above / for an absolute directory', () => {
    expect(localLinkTargets({ dependencies: { a: 'link:../../../x' } }, '/p')).toEqual(['/x']);
  });

  it('accepts backslash separators', () => {
    expect(localLinkTargets({ dependencies: { a: 'link:..\\packages\\a' } }, 'frontend')).toEqual(['packages/a']);
  });

  it('exports the shared caps', () => {
    expect(MAX_LINKED_PACKAGES).toBe(64);
    expect(MAX_MANIFEST_BYTES).toBe(1024 * 1024);
  });
});

describe('normalizeRoot', () => {
  it('drops leading, trailing and doubled slashes; the project root is the empty string', () => {
    expect(normalizeRoot('/frontend/')).toBe('frontend');
    expect(normalizeRoot('//a//b')).toBe('a/b');
    expect(normalizeRoot('/')).toBe('');
  });
});

describe('readCappedManifest', () => {
  it('returns the manifest object, or why there is none', () => {
    expect(readCappedManifest('{"name":"x"}')).toEqual({ manifest: { name: 'x' } });
    expect(readCappedManifest(undefined)).toEqual({ problem: 'absent' });
    expect(readCappedManifest('{ nope')).toMatchObject({ problem: 'invalid' });
    for (const text of ['[]', '3', 'null']) expect(readCappedManifest(text)).toEqual({ problem: 'not-an-object' });
  });

  it('refuses text over the byte cap, by the byte length the caller knows or by measuring', () => {
    const big = JSON.stringify({ pad: 'x'.repeat(MAX_MANIFEST_BYTES) });
    expect(readCappedManifest(big)).toEqual({ problem: 'too-large' });
    expect(readCappedManifest('{}', MAX_MANIFEST_BYTES + 1)).toEqual({ problem: 'too-large' });
    // Multi-byte text: fewer characters than the cap, more bytes.
    expect(readCappedManifest(JSON.stringify({ pad: '\u20ac'.repeat(MAX_MANIFEST_BYTES / 3 + 10) }))).toEqual({ problem: 'too-large' });
  });
});
