/**
 * The kept tree selection (`selectionCache.ts`) and what feeds it: a second files request does not walk again, any change
 * the watch reports drops it, concurrent requests share one walk, a change during a walk is not kept, and a client that
 * leaves never cancels a walk another is waiting on. Also the scan throttle (`scanReporter.ts`).
 */
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FilesLine } from '../../src/launcher/filesStream.js';
import { streamProjectTree } from '../../src/launcher/server/projectFiles.js';
import type { TreeSelection } from '../../src/launcher/server/projectSelection.js';
import { createScanReporter, SCAN_INTERVAL_MS } from '../../src/launcher/server/scanReporter.js';
import { createSelectionCache } from '../../src/launcher/server/selectionCache.js';
import { tempProject } from './launcherHelpers.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});
function project(files: Record<string, string>): string {
  const made = tempProject(files);
  cleanups.push(made.cleanup);
  return realpathSync(made.dir);
}

describe('createScanReporter', () => {
  it('lets a line through at most once every interval, and a closing line only after one was sent', () => {
    let clock = 0;
    const reporter = createScanReporter(() => clock);
    const scan = { files: 1, bytes: 2, folder: 'a' };
    expect(reporter.due(scan)).toBeNull();
    expect(reporter.last(scan)).toBeNull(); // a quick walk sends none
    clock = SCAN_INTERVAL_MS - 1;
    expect(reporter.due(scan)).toBeNull();
    clock = SCAN_INTERVAL_MS;
    expect(reporter.due(scan)).toEqual({ kind: 'scan', ...scan });
    clock = SCAN_INTERVAL_MS + 10;
    expect(reporter.due(scan)).toBeNull();
    expect(reporter.last(scan)).toEqual({ kind: 'scan', ...scan });
  });
});

describe('createSelectionCache', () => {
  it('regression: a second request for the same key does not run again; another key does', async () => {
    const cache = createSelectionCache<string, never>();
    const start = vi.fn(async () => 'walked');
    const first = cache.run('k', start);
    expect(await first.promise).toBe('walked');
    expect(first.cached).toBe(false);
    const second = cache.run('k', start);
    expect(await second.promise).toBe('walked');
    expect(second.cached).toBe(true);
    await cache.run('other', start).promise;
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('regression: invalidate drops the kept selection, so the next request runs again', async () => {
    const cache = createSelectionCache<string, never>();
    const start = vi.fn(async () => 'walked');
    await cache.run('k', start).promise;
    cache.invalidate();
    expect(cache.run('k', start).cached).toBe(false);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it('regression: concurrent requests for the same key share ONE run, and each hears what it reports', async () => {
    const cache = createSelectionCache<string, number>();
    let release!: () => void;
    let report!: (line: number) => void;
    const start = vi.fn((emit: (line: number) => void) => {
      report = emit;
      return new Promise<string>((resolve) => void (release = () => resolve('walked')));
    });
    const a = cache.run('k', start);
    const b = cache.run('k', start);
    const heardA: number[] = [];
    const heardB: number[] = [];
    a.subscribe((line) => heardA.push(line));
    const stopB = b.subscribe((line) => heardB.push(line));
    report(1);
    stopB();
    report(2);
    release();
    expect(await Promise.all([a.promise, b.promise])).toEqual(['walked', 'walked']);
    expect(start).toHaveBeenCalledTimes(1);
    expect(heardA).toEqual([1, 2]);
    expect(heardB).toEqual([1]);
  });

  it('regression: a change during a walk is not kept (those waiting still get the answer), and a failed walk is not kept', async () => {
    const cache = createSelectionCache<string, never>();
    let release!: () => void;
    const slow = vi.fn(() => new Promise<string>((resolve) => void (release = () => resolve('stale'))));
    const waiting = cache.run('k', slow);
    cache.invalidate(); // the watch reported a change while the walk ran
    release();
    expect(await waiting.promise).toBe('stale');
    const fresh = vi.fn(async () => 'fresh');
    expect(cache.run('k', fresh).cached).toBe(false);
    expect(fresh).toHaveBeenCalledTimes(1);
    const failing = vi.fn(async () => Promise.reject(new Error('boom')));
    await expect(cache.run('f', failing).promise).rejects.toThrow('boom');
    await new Promise((resolve) => setTimeout(resolve, 0));
    await cache.run('f', async () => 'ok').promise;
    expect(failing).toHaveBeenCalledTimes(1);
  });
});

describe('streamProjectTree with a kept selection', () => {
  async function drain(stream: AsyncIterable<FilesLine>): Promise<FilesLine[]> {
    const lines: FilesLine[] = [];
    for await (const line of stream) lines.push(line);
    return lines;
  }
  const pathsOf = (lines: FilesLine[]): string[] => lines.filter((line) => line.kind === 'file').map((line) => (line as { path: string }).path);
  const make = () => {
    const root = project({ 'a.txt': 'a', 'b.txt': 'b' });
    const cache = createSelectionCache<TreeSelection, FilesLine>();
    const logs: string[] = [];
    const stream = () => streamProjectTree(root, undefined, undefined, [], undefined, undefined, undefined, { cache, onLog: (line) => logs.push(line) });
    return { root, cache, logs, stream };
  };

  it('regression: a second request does not walk again (a file added since is not listed) but reads every file afresh', async () => {
    const { root, cache, logs, stream } = make();
    expect(pathsOf(await drain(stream()))).toEqual(['a.txt', 'b.txt']);
    writeFileSync(join(root, 'c.txt'), 'c');
    writeFileSync(join(root, 'a.txt'), 'changed');
    const again = await drain(stream());
    expect(pathsOf(again)).toEqual(['a.txt', 'b.txt']);
    expect(again.find((line) => line.kind === 'file' && line.path === 'a.txt')).toMatchObject({ content: 'changed' });
    expect(logs[1]).toContain('kept from an earlier request');
    expect(logs[0]).not.toContain('kept from an earlier request');
    cache.invalidate(); // what the watch does on the change
    expect(pathsOf(await drain(stream()))).toEqual(['a.txt', 'b.txt', 'c.txt']);
  });

  it('regression: concurrent streams share one walk, and one that leaves does not cancel the walk the other waits on', async () => {
    const { cache, stream } = make();
    const runs: ReturnType<typeof cache.run>[] = [];
    const original = cache.run.bind(cache);
    cache.run = (key, start) => {
      const run = original(key, start);
      runs.push(run);
      return run;
    };
    const leaving = stream();
    const staying = stream();
    const pending = leaving.next(); // starts the shared run
    const stayingLines = drain(staying);
    await pending;
    await leaving.return(undefined);
    expect(pathsOf(await stayingLines)).toEqual(['a.txt', 'b.txt']);
    expect(runs).toHaveLength(2); // both asked ...
    expect(runs[1]!.promise).toBe(runs[0]!.promise); // ... and were given the same walk
  });

  it('a stream without a cache walks every time', async () => {
    const root = project({ 'a.txt': 'a' });
    const first = await drain(streamProjectTree(root));
    writeFileSync(join(root, 'b.txt'), 'b');
    expect(pathsOf(await drain(streamProjectTree(root)))).toEqual(['a.txt', 'b.txt']);
    expect(pathsOf(first)).toEqual(['a.txt']);
  });
});
