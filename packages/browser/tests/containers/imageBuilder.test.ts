/** Dockerfile builds without a virtual machine: every instruction but `RUN`. */
import { describe, expect, it, vi } from 'vitest';
import { buildImage, type BuildHost } from '../../src/containers/imageBuilder.js';

const encoder = new TextEncoder();
const host = (): BuildHost => ({ pull: vi.fn(), boot: vi.fn(async () => Promise.reject(new Error('no machine here'))), memoryMb: 512, log: vi.fn() });
const build = (dockerfile: string, files: Record<string, string> = {}, options: { target?: string; args?: Record<string, string> } = {}) =>
  buildImage({ dockerfile, files: Object.fromEntries(Object.entries(files).map(([path, text]) => [path, encoder.encode(text)])), ...options }, host());
const paths = ({ rootfs }: Awaited<ReturnType<typeof build>>) => [...rootfs.values()].filter(({ type }) => type === 'file').map(({ path }) => path).sort();

describe('buildImage', () => {
  it('copies files and directories as Docker does', async () => {
    const files = { 'src/a.txt': 'a', 'src/sub/b.txt': 'b', 'run.sh': '#!/bin/sh\n' };
    const image = await build('FROM scratch\nWORKDIR /app\nCOPY src .\nCOPY run.sh bin/\nCOPY --chown=5:6 --chmod=600 src/a.txt /etc/one', files);
    expect(paths(image)).toEqual(['app/a.txt', 'app/bin/run.sh', 'app/sub/b.txt', 'etc/one']);
    expect(image.rootfs.get('app/bin/run.sh')).toMatchObject({ mode: 0o755 });
    expect(image.rootfs.get('etc/one')).toMatchObject({ mode: 0o600, uid: 5, gid: 6 });
  });

  it('builds only the stages the target needs, and copies between them', async () => {
    const dockerfile = 'FROM scratch AS files\nCOPY a.txt /out/a.txt\nFROM broken/image AS unused\nRUN false\nFROM scratch\nCOPY --from=files /out /srv';
    expect(paths(await build(dockerfile, { 'a.txt': 'a' }))).toEqual(['srv/a.txt']);
    await expect(build(dockerfile, { 'a.txt': 'a' }, { target: 'missing' })).rejects.toThrow('no stage "missing"');
  });

  it('keeps the settings, with arguments expanded', async () => {
    const { settings } = await build('ARG BASE=scratch\nFROM $BASE\nARG VERSION=1\nENV V=$VERSION-x\nENTRYPOINT ["/run"]\nCMD ["--port", "80"]\nUSER 1000\nSTOPSIGNAL SIGINT', {}, { args: { VERSION: '2' } });
    expect(settings).toMatchObject({ Env: ['V=2-x'], Entrypoint: ['/run'], Cmd: ['--port', '80'], User: '1000', StopSignal: 'SIGINT' });
  });

  it('names the line of what it cannot do', async () => {
    await expect(build('FROM scratch\nCOPY missing.txt /')).rejects.toThrow('line 2: missing.txt is not in the build context');
    await expect(build('FROM scratch\nCOPY ../up /', { a: 'a' })).rejects.toThrow('line 2: ../up leaves the build context');
  });
});
