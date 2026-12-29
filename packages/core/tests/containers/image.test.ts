import { describe, expect, it } from 'vitest';
import { applyLayers, effectiveCommand, layerProblem, parseImageReference, resolveGuestUser, resolveInRootfs, rootfsArchive, rootfsBytes, selectPlatform, untar, writeTar, type TarEntry } from '../../src/containers/index.js';

const text = new TextEncoder();
const file = (path: string, content = '', extra: Partial<TarEntry> = {}): TarEntry => ({ path, type: 'file', mode: 0o644, data: text.encode(content), ...extra });
const dir = (path: string): TarEntry => ({ path, type: 'directory', mode: 0o755, data: new Uint8Array(0) });
const link = (path: string, linkpath: string, hard = false): TarEntry => ({ path, type: 'symlink', mode: 0o777, data: new Uint8Array(0), linkpath, ...(hard ? { hardlink: true as const } : {}) });
const contentOf = (entry: TarEntry | undefined) => entry && new TextDecoder().decode(entry.data);

describe('parseImageReference', () => {
  const digest = `sha256:${'a'.repeat(64)}`;
  it.each([
    ['redis', { registry: 'registry-1.docker.io', repository: 'library/redis', tag: 'latest' }],
    ['docker.io/library/redis:alpine', { registry: 'registry-1.docker.io', repository: 'library/redis', tag: 'alpine' }],
    ['owner/app:1.2', { registry: 'registry-1.docker.io', repository: 'owner/app', tag: '1.2' }],
    ['ghcr.io/owner/app', { registry: 'ghcr.io', repository: 'owner/app', tag: 'latest' }],
    [`quay.io/a/b@${digest}`, { registry: 'quay.io', repository: 'a/b', digest }],
  ])('reads %s', (name, reference) => expect(parseImageReference(name)).toEqual({ ok: true, reference }));

  it.each(['', 'Redis', 'a b', 'ghcr.io/../etc', 'redis@sha256:abc', 'redis:bad tag', 'evil.com?x/y', 'user@evil.com/app'])('refuses %j', (name) => expect(parseImageReference(name).ok).toBe(false));
});

describe('selectPlatform', () => {
  const manifest = (architecture: string, os = 'linux') => ({ mediaType: 'm', digest: architecture, size: 1, platform: { os, architecture } });
  it('picks linux/386', () => expect(selectPlatform({ manifests: [manifest('amd64'), manifest('386')] })).toMatchObject({ ok: true, manifest: { digest: '386' } }));
  it('names what the image has instead', () => {
    const choice = selectPlatform({ manifests: [manifest('amd64'), manifest('arm64'), manifest('unknown', 'unknown')] });
    expect(choice).toEqual({ ok: false, reason: 'It has no linux/386 build, the only kind that runs here (it has: linux/amd64, linux/arm64).' });
  });
  it('refuses zstd layers', () => expect(layerProblem({ mediaType: 'application/vnd.oci.image.layer.v1.tar+zstd', digest: '', size: 0 })).toContain('only gzip'));
});

it('keeps ENTRYPOINT and replaces CMD, as Docker does', () => {
  const image = { Entrypoint: ['/entry.sh'], Cmd: ['redis-server'] };
  expect(effectiveCommand(image, {})).toEqual(['/entry.sh', 'redis-server']);
  expect(effectiveCommand(image, { command: 'redis-server', args: ['--save', ''] })).toEqual(['/entry.sh', 'redis-server', '--save', '']);
});

describe('layers', () => {
  it('applies whiteouts and opaque directories to lower layers only', () => {
    const rootfs = applyLayers([
      [dir('etc'), file('etc/a', '1'), file('etc/b', '1'), dir('opt'), file('opt/old', '1')],
      [file('etc/a', '2'), file('etc/.wh.b'), file('opt/new', '2'), file('opt/.wh..wh..opq')],
    ]);
    expect([...rootfs.keys()].sort()).toEqual(['etc', 'etc/a', 'opt', 'opt/new']);
    expect(contentOf(rootfs.get('etc/a'))).toBe('2');
  });

  it.each(['../evil', 'a/../../evil', '/../evil'])('refuses the path %s', (path) => expect(() => applyLayers([[file(path)]])).toThrow('leaves its root'));

  it('keeps a symbolic link that points out of the root inside it', () => {
    const rootfs = applyLayers([[link('lib', '../../usr/lib'), dir('usr'), dir('usr/lib')], [file('lib/x', 'x')]]);
    expect(rootfs.has('usr/lib/x')).toBe(true);
    expect(() => resolveInRootfs(new Map([['a', link('a', 'b')], ['b', link('b', 'a')]]), 'a/x')).toThrow('loop');
  });

  it('stores hard links once and writes them as links again', () => {
    const rootfs = applyLayers([[dir('bin'), file('bin/busybox', 'program', { mode: 0o755 }), link('bin/ls', 'bin/busybox', true)]]);
    expect(contentOf(rootfs.get('bin/ls'))).toBe('program');
    expect(rootfsBytes(rootfs)).toBe(4096);
    expect(untar(rootfsArchive(rootfs)).at(-1)).toMatchObject({ path: 'bin/ls', hardlink: true, linkpath: 'bin/busybox' });
  });
});

it('writes archives that read back: modes, owners, times, links and long names', () => {
  const long = `${'d'.repeat(90)}/${'é'.repeat(70)}`;
  const entries = [dir('d/'), file(long, 'x'.repeat(513), { mode: 0o4755, uid: 999, gid: 1000, mtime: 1_700_000_000 }), link('l', long), link('h', long, true)];
  expect(untar(writeTar(entries))).toEqual(entries);
});

describe('resolveGuestUser', () => {
  const rootfs = applyLayers([[dir('etc'), file('etc/passwd', 'root:x:0:0:root:/root:/bin/sh\nredis:x:999:1000::/home/redis:/bin/false\n'), file('etc/group', 'redis:x:1000:\nother:x:5:\n')]]);
  it('is root by default', () => expect(resolveGuestUser(rootfs, undefined)).toMatchObject({ ok: true, user: { uid: 0 } }));
  it.each(['redis', '999', 'redis:redis', '999:1000'])('finds %s', (user) => expect(resolveGuestUser(rootfs, user)).toMatchObject({ ok: true, user: { name: 'redis', uid: 999, gid: 1000, home: '/home/redis' } }));
  it.each(['nobody', '1234', 'redis:other'])('refuses %s rather than run as root', (user) => expect(resolveGuestUser(rootfs, user).ok).toBe(false));
});
