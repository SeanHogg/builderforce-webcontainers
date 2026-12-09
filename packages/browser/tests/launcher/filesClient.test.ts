/**
 * The page's reading of the files stream (`filesClient.ts`, `launchConfig.ts` `files()`): the snapshot is rebuilt as
 * callers always got it, while the plan and the throttled progress reach the callbacks; and who reads each folder
 * (`filesPlanContext.ts`) is taken from the manifest's services.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeFilesLine, type FilesLine } from '../../src/launcher/filesStream.js';
import { DEFAULT_LAUNCHER_LABELS } from '../../src/launcher/labels.js';
import { readFilesStream } from '../../src/launcher/page/filesClient.js';
import { createLaunchClient } from '../../src/launcher/page/launchConfig.js';
import type { FilesPlan, FilesProgress, FilesScan } from '../../src/launcher/page/launchProgress.js';
import type { LaunchInfo } from '../../src/launcher/protocol.js';
import { filesRequestFor, planContextFor } from '../../src/launcher/server/filesPlanContext.js';
import { expandLinkedRoots } from '../../src/launcher/server/linkedRoots.js';
import { resolveExcludedDirectories } from '../../src/launcher/server/projectFiles.js';
import { createProjectIgnore } from '../../src/launcher/server/projectIgnore.js';

const planLine = (totalFiles: number): FilesLine => ({ kind: 'plan', root: '/p', totalFiles, totalBytes: totalFiles, folders: [{ path: '', files: totalFiles, bytes: totalFiles, usedBy: [] }], skipped: [] });
const fileLine = (index: number): FilesLine => ({ kind: 'file', path: `f${index}.txt`, content: 'x' });
const endLine: FilesLine = { kind: 'end', skipped: ['s.txt'], capped: 2 };

/** A streamed response whose body arrives in `pieces` (so lines straddle chunks). */
function streamed(pieces: string[], status = 200): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const piece of pieces) controller.enqueue(encoder.encode(piece));
      controller.close();
    },
  }), { status });
}

describe('readFilesStream', () => {
  it('rebuilds the snapshot, tells the plan first, and ends with one progress report', async () => {
    const wire = [planLine(2), fileLine(0), { kind: 'file', path: 'b.bin', base64: 'AAH/' } as FilesLine, endLine].map(encodeFilesLine).join('');
    const plans: FilesPlan[] = [];
    const progress: FilesProgress[] = [];
    const snapshot = await readFilesStream(streamed([wire.slice(0, 17), wire.slice(17, 90), wire.slice(90)]), { now: () => 0, onPlan: (plan) => plans.push(plan), onProgress: (p) => progress.push(p) });
    expect(snapshot).toEqual({ files: { 'f0.txt': 'x' }, binary: { 'b.bin': 'AAH/' }, skipped: ['s.txt'], capped: 2 });
    expect(plans).toEqual([{ root: '/p', totalFiles: 2, totalBytes: 2, folders: [{ path: '', files: 2, bytes: 2, usedBy: [] }], skipped: [] }]);
    expect(progress).toEqual([{ files: 2, bytes: 4, folder: '', path: 'b.bin' }]);
  });

  it('regression: progress is at most every 100 ms and every 1%, whichever comes later, plus once at the end', async () => {
    const total = 1000;
    const wire = [planLine(total), ...Array.from({ length: total }, (_, i) => fileLine(i)), endLine].map(encodeFilesLine).join('');
    let clock = 0;
    const seen: number[] = [];
    // Each file takes 5 ms: 100 ms is 20 files (2%), so the time bound holds, and 1% (10 files) is met by then.
    const lines = wire.split('\n');
    const pieces = lines.map((line) => `${line}\n`).slice(0, -1);
    await readFilesStream(streamed(pieces), { now: () => (clock += 5), onProgress: (p) => seen.push(p.files) });
    expect(seen[seen.length - 1]).toBe(total);
    const mid = seen.slice(0, -1);
    expect(mid.length).toBeGreaterThan(0);
    expect(mid.length).toBeLessThanOrEqual(total / 20);
    for (let i = 1; i < mid.length; i++) expect(mid[i]! - mid[i - 1]!).toBeGreaterThanOrEqual(20);
  });

  it('regression: a fast stream does not report every file; the 1% step holds when time allows', async () => {
    const total = 1000;
    const wire = [planLine(total), ...Array.from({ length: total }, (_, i) => fileLine(i)), endLine].map(encodeFilesLine).join('');
    let clock = 0;
    const seen: number[] = [];
    // 1 ms a line: after 100 ms ~99 files have arrived, which is past 1%, so the time bound decides (~every 100 files).
    await readFilesStream(streamed([wire]), { now: () => clock++, onProgress: (p) => seen.push(p.files) });
    expect(seen.length).toBeLessThan(20);
    expect(seen[seen.length - 1]).toBe(total);
  });

  it('a stream that stops without its end line fails, and reports no final progress', async () => {
    const progress = vi.fn();
    const cut = [planLine(3), fileLine(0)].map(encodeFilesLine).join('');
    await expect(readFilesStream(streamed([cut]), { now: () => 0, onProgress: progress })).rejects.toThrow(/before its last line/);
    expect(progress).not.toHaveBeenCalled();
  });

  it('an empty project still reports once', async () => {
    const progress: FilesProgress[] = [];
    await readFilesStream(streamed([[planLine(0), { kind: 'end', skipped: [], capped: 0 } as FilesLine].map(encodeFilesLine).join('')]), { onProgress: (p) => progress.push(p) });
    expect(progress).toEqual([{ files: 0, bytes: 0, folder: '', path: '' }]);
  });
});

describe('createLaunchClient files()', () => {
  it('hands the callers the same snapshot as before, with the optional callbacks fed', async () => {
    const wire = [planLine(1), fileLine(0), endLine].map(encodeFilesLine).join('');
    const client = createLaunchClient('tok-tok-tok-tok-tok', async () => streamed([wire]));
    const plans: FilesPlan[] = [];
    const progress: FilesProgress[] = [];
    expect(await client.files(['svc'], { only: true }, (p) => progress.push(p), (plan) => plans.push(plan))).toEqual({ files: { 'f0.txt': 'x' }, binary: {}, skipped: ['s.txt'], capped: 2 });
    expect(plans).toHaveLength(1);
    expect(progress.at(-1)).toEqual({ files: 1, bytes: 1, folder: '', path: 'f0.txt' });
    expect(await createLaunchClient('tok-tok-tok-tok-tok', async () => streamed([wire])).files()).toEqual({ files: { 'f0.txt': 'x' }, binary: {}, skipped: ['s.txt'], capped: 2 });
  });

  it('reports a refused request with its status', async () => {
    const client = createLaunchClient('tok-tok-tok-tok-tok', async () => new Response('no', { status: 403 }));
    await expect(client.files()).rejects.toThrow(/403/);
  });
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe('planContextFor: who reads each folder', () => {
  function project(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'bfwc-plan-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    for (const [path, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), contents);
    }
    return realpathSync(dir);
  }
  const info = (manifest: unknown): LaunchInfo => ({
    projectId: 'p0123456789abcdef01234567', runtimeVersion: '2026.11.47', environment: null, manifestText: JSON.stringify(manifest), projectDir: '/work/shop', manifestPath: '/work/shop/.builderforce/builderforce.json', manifestRel: '.builderforce/builderforce.json', manifestSource: 'file',
    relayUrl: 'https://127.0.0.1:4000/__bfwc/relay.html', previewOriginTemplate: 'https://{key}.localhost:4000', hostWorkerUrl: 'https://localhost:4000/__bfwc/process-worker.js',
    dotnet: { bundleUrl: null, reason: 'x' }, aiRelay: false,
  });
  const manifest = {
    version: 1,
    services: {
      api: { runtime: 'node', root: '/api', command: 'npm start', port: 8000 },
      web: { runtime: 'node', root: '/frontend', command: 'npm run dev', port: 3000, role: 'frontend', reads: ['/shared'] },
    },
  };
  const input = (root: string, launchInfo: () => Promise<LaunchInfo>, onWarning = vi.fn()) =>
    ({ root, launchInfo, labels: DEFAULT_LAUNCHER_LABELS, excluded: resolveExcludedDirectories(), ignore: createProjectIgnore(root), onWarning });

  it("a folder's readers are the services whose root or declared reads cover it, and the packages they link", async () => {
    const root = project({ 'api/package.json': JSON.stringify({ dependencies: { lib: 'link:../packages/lib' } }), 'api/a.ts': 'a', 'frontend/w.ts': 'w', 'shared/s.ts': 's', 'packages/lib/package.json': '{}', 'other/o.ts': 'o' });
    const context = await planContextFor(input(root, async () => info(manifest)));
    expect(context.root).toBe(root);
    expect(context.usedBy('api')).toEqual(['api']);
    expect(context.usedBy('frontend')).toEqual(['web']);
    expect(context.usedBy('shared')).toEqual(['web']);
    expect(context.usedBy('packages')).toEqual(['api']);
    expect(context.usedBy('other')).toEqual([]);
    expect(context.usedBy('')).toEqual(['api', 'web']);
    expect(context.skipped).toContain('node_modules');
  });

  it('a service at the project root reads every folder', async () => {
    const root = project({ 'a/x.ts': 'x' });
    const rooted = { version: 1, services: { app: { runtime: 'node', command: 'npm start', port: 3000 } } };
    expect((await planContextFor(input(root, async () => info(rooted)))).usedBy('a')).toEqual(['app']);
  });

  it('regression: a manifest that makes no plan, or a launch info that fails, still gives a context; the failure is reported, not swallowed', async () => {
    const root = project({});
    expect((await planContextFor(input(root, async () => info(null)))).usedBy('api')).toEqual([]);
    const onWarning = vi.fn();
    const context = await planContextFor(input(root, async () => Promise.reject(new Error('boom')), onWarning));
    expect(context.usedBy('api')).toEqual([]);
    expect(onWarning).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });

  it("regression: a database reads no project files: it is named for no folder, though it has no root of its own", async () => {
    const root = project({ 'api/a.ts': 'a', 'other/o.ts': 'o' });
    // A manifest declares a database as a resource; the plan turns it into a `database` service (with no root) that api uses.
    const withDb = { version: 1, resources: { db: { type: 'postgres' } }, services: { api: { runtime: 'node', root: '/api', command: 'npm start', port: 8000, uses: ['db'] } } };
    const context = await planContextFor(input(root, async () => info(withDb)));
    expect(context.usedBy('api')).toEqual(['api']);
    expect(context.usedBy('other')).toEqual([]);
    expect(context.usedBy('')).toEqual(['api']);
    expect(context.usedBy('anything')).not.toContain('db');
  });

  it('regression: the plan names the project as the user gave it, not its real path', async () => {
    const root = project({});
    const context = await planContextFor({ ...input(root, async () => info(null)), projectDir: 'C:/Users/me/shop' });
    expect(context.root).toBe('C:/Users/me/shop');
  });

  it('regression: one files request expands each folder once, builds the read order and the readers from it, and asks for the launch once', async () => {
    const root = project({ 'api/package.json': JSON.stringify({ dependencies: { lib: 'link:../packages/lib' } }), 'web/package.json': JSON.stringify({ dependencies: { lib: 'link:../packages/lib' } }), 'packages/lib/package.json': '{}' });
    const both = {
      version: 1,
      services: { api: { runtime: 'node', root: '/api', command: 'npm start', port: 8000 }, web: { runtime: 'node', root: '/web', command: 'npm run dev', port: 3000 } },
    };
    const launchInfo = vi.fn(async () => info(both));
    const { roots, plan } = await filesRequestFor(input(root, launchInfo), ['api', 'web']);
    expect(roots).toEqual(await expandLinkedRoots(root, ['api', 'web'], { excluded: resolveExcludedDirectories(), ignore: createProjectIgnore(root) }));
    expect(roots).toEqual(['api', 'packages/lib', 'web']);
    expect(launchInfo).toHaveBeenCalledTimes(1);
    expect(plan.usedBy('packages')).toEqual(['api', 'web']);
  });

  it('regression: a linked package that cannot be followed is reported through onWarning, not dropped', async () => {
    const root = project({ 'api/a.ts': 'a' });
    mkdirSync(join(root, 'api', 'package.json')); // a directory where the manifest should be
    const onWarning = vi.fn();
    await filesRequestFor(input(root, async () => info(null), onWarning), ['api']);
    expect(onWarning).toHaveBeenCalledWith(expect.stringContaining('package.json'));
  });
});

describe('scan lines on the page', () => {
  const scan = (files: number): FilesLine => ({ kind: 'scan', files, bytes: files * 10, folder: 'api' });

  it('regression: readFilesStream hands scan lines to onScan, in order, and the snapshot is the one without them', async () => {
    const wire = [scan(1), scan(5), planLine(1), fileLine(0), endLine].map(encodeFilesLine).join('');
    const scans: FilesScan[] = [];
    const snapshot = await readFilesStream(streamed([wire.slice(0, 20), wire.slice(20)]), { onScan: (s) => scans.push(s) });
    expect(scans).toEqual([{ files: 1, bytes: 10, folder: 'api' }, { files: 5, bytes: 50, folder: 'api' }]);
    expect(snapshot).toEqual({ files: { 'f0.txt': 'x' }, binary: {}, skipped: ['s.txt'], capped: 2 });
  });

  it('regression: a stream with only scan lines before the end is still cut short, not an empty project', async () => {
    await expect(readFilesStream(streamed([[scan(1), scan(2)].map(encodeFilesLine).join('')]))).rejects.toThrow(/before its last line/);
  });

  it('regression: a file line before the plan is refused by the page', async () => {
    await expect(readFilesStream(streamed([[fileLine(0), planLine(1), endLine].map(encodeFilesLine).join('')]))).rejects.toThrow(/before its plan/);
  });

  it('LaunchClient.files passes onScan after onPlan', async () => {
    const wire = [scan(2), planLine(1), fileLine(0), endLine].map(encodeFilesLine).join('');
    const scans: FilesScan[] = [];
    await createLaunchClient('tok-tok-tok-tok-tok', async () => streamed([wire])).files([], {}, undefined, undefined, (s) => scans.push(s));
    expect(scans).toEqual([{ files: 2, bytes: 20, folder: 'api' }]);
  });
});
