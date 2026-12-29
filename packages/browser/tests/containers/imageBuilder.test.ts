/** Dockerfile builds without a virtual machine: every instruction but `RUN`. */
import { describe, expect, it, vi } from 'vitest';
import { tar } from '@seanhogg/builderforce-webcontainers-core';
import { untar } from '@seanhogg/builderforce-webcontainers-core/containers';
import { buildImage, type BuildHost } from '../../src/containers/imageBuilder.js';
import type { Machine } from '../../src/containers/machine.js';

const encoder = new TextEncoder();
const host = (): BuildHost => ({ pull: vi.fn(), boot: vi.fn(async () => Promise.reject(new Error('no machine here'))), memoryMb: 512, log: vi.fn() });
const build = (dockerfile: string, files: Record<string, string> = {}, options: { target?: string; args?: Record<string, string> } = {}) =>
  buildImage({ dockerfile, files: Object.fromEntries(Object.entries(files).map(([path, text]) => [path, encoder.encode(text)])), ...options }, host());
const paths = ({ rootfs }: Awaited<ReturnType<typeof build>>) => [...rootfs.values()].filter(({ type }) => type === 'file').map(({ path }) => path).sort();

/** A machine whose every `RUN` succeeds and leaves `made` beside the files it was started with. */
function machines(made: Record<string, string>) {
  const started: string[][] = [];
  const boot = vi.fn(async () => {
    const files = new Map<string, string | Uint8Array>();
    return {
      writeFile: async (name: string, content: string | Uint8Array) => void files.set(name, content),
      next: async (kinds: string | string[]) => ({ kind: [kinds].flat()[0], code: 0 }),
      send: (command: string) => void (command === 'start' && started.push(untar(files.get('rootfs.tar') as Uint8Array).map(({ path }) => path))),
      takeFile: async (name: string) => (name === 'snapshot.tar' ? tar(made) : new Uint8Array(0)),
      destroy: async () => undefined,
    } as unknown as Machine;
  });
  return { boot, started };
}

describe('buildImage', () => {
  it('runs what comes before WORKDIR and USER first, so they see the folder and the user it made', async () => {
    const { boot, started } = machines({ 'etc/passwd': 'app:x:1000:1000::/home/app:/bin/sh\n' });
    const dockerfile = 'FROM scratch\nRUN mkdir /app && adduser app\nRUN true\nWORKDIR /app\nUSER app\nRUN id';
    await buildImage({ dockerfile, files: {} }, { ...host(), boot });
    expect(started).toHaveLength(2);
    expect(started[0]).not.toContain('app/');
    expect(started[1]).toEqual(expect.arrayContaining(['app/', 'etc/passwd']));
  });

  it('drops the base image’s CMD at an ENTRYPOINT, and keeps the stage’s own', async () => {
    expect((await build('FROM scratch AS base\nCMD ["old"]\nFROM base\nENTRYPOINT ["/run"]')).settings.Cmd).toBeNull();
    expect((await build('FROM scratch\nCMD ["--port", "80"]\nENTRYPOINT ["/run"]')).settings.Cmd).toEqual(['--port', '80']);
  });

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

  it('pulls an image once, and one stage’s changes never reach another', async () => {
    const pull = vi.fn(async () => ({ digest: 'sha256:0', config: { config: {} }, layers: [] }));
    const image = await buildImage({ dockerfile: 'FROM demo AS first\nWORKDIR /made\nFROM demo\nCOPY --from=first /made /copied', files: {} }, { ...host(), pull });
    expect(pull).toHaveBeenCalledTimes(1);
    expect(image.rootfs.has('made')).toBe(false);
  });

  it('names the line of what it cannot do', async () => {
    await expect(build('FROM scratch\nCOPY missing.txt /')).rejects.toThrow('line 2: missing.txt is not in the build context');
    await expect(build('FROM scratch\nCOPY ../up /', { a: 'a' })).rejects.toThrow('line 2: ../up leaves the build context');
  });
});
