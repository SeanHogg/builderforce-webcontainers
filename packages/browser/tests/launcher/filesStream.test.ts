/**
 * The files stream (`filesStream.ts`): the NDJSON writer, the incremental parser and the snapshot it rebuilds, and the
 * server's stream of a real tree (`streamProjectTree`): its plan counted before any content, each file in read order,
 * and the `end` line carrying what was left out.
 */
import { realpathSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createFilesLineParser, createSnapshotBuilder, encodeFilesLine, fileLineBytes, folderOfPath, snapshotFromFilesStream, type FilesLine,
} from '../../src/launcher/filesStream.js';
import type { PlanContext } from '../../src/launcher/server/filesPlan.js';
import { readProjectTree, streamProjectTree } from '../../src/launcher/server/projectFiles.js';
import { tempProject } from './launcherHelpers.js';

const plan: FilesLine = { kind: 'plan', root: '/p', totalFiles: 2, totalBytes: 5, folders: [{ path: '', files: 2, bytes: 5, usedBy: ['web'] }], skipped: ['node_modules'] };
const text: FilesLine = { kind: 'file', path: 'a.txt', content: 'héllo "q"\nnext' };
const binary: FilesLine = { kind: 'file', path: 'b.bin', base64: Buffer.from([0, 255, 7]).toString('base64') };
const end: FilesLine = { kind: 'end', skipped: ['big.txt'], capped: 3 };

describe('encodeFilesLine and the parser', () => {
  it('writes one JSON object per line, a newline after each, however much text the file holds', () => {
    expect(encodeFilesLine(text)).toBe(`${JSON.stringify(text)}\n`);
    expect(encodeFilesLine(text).split('\n')).toHaveLength(2); // a newline inside the content is escaped, never a line break
  });

  it('reads whole lines, text and base64 files, a plan and an end that carries skipped and capped', () => {
    const parser = createFilesLineParser();
    const lines = parser.push([plan, text, binary, end].map(encodeFilesLine).join(''));
    expect(lines).toEqual([plan, text, binary, end]);
    expect(parser.finish()).toEqual([]);
  });

  it('regression: a chunk may end anywhere, even inside a line or a multi-byte character: the lines come out the same', () => {
    const whole = [plan, text, binary, end].map(encodeFilesLine).join('');
    for (const size of [1, 2, 3, 7, 50, whole.length]) {
      const parser = createFilesLineParser();
      const got: FilesLine[] = [];
      for (let at = 0; at < whole.length; at += size) got.push(...parser.push(whole.slice(at, at + size)));
      got.push(...parser.finish());
      expect(got, `chunks of ${size}`).toEqual([plan, text, binary, end]);
    }
  });

  it('a last line without its newline is returned by finish; a half line is an error, never a smaller file', () => {
    const parser = createFilesLineParser();
    expect(parser.push(JSON.stringify(end))).toEqual([]);
    expect(parser.finish()).toEqual([end]);
    const cut = createFilesLineParser();
    cut.push('{"kind":"file","path":"a.txt","con');
    expect(() => cut.finish()).toThrow(/not JSON/);
  });

  it('refuses a line of an unknown kind, and ignores blank lines', () => {
    const parser = createFilesLineParser();
    expect(parser.push(`\n\n${encodeFilesLine(end)}`)).toEqual([end]);
    expect(() => parser.push('{"kind":"nope"}\n')).toThrow(/unknown kind/);
  });

  it('counts the bytes of a file line: UTF-8 for text, decoded length for base64 (with and without padding)', () => {
    expect(fileLineBytes({ kind: 'file', path: 'a', content: 'héllo' })).toBe(6);
    for (const bytes of [[1], [1, 2], [1, 2, 3], [0, 255, 7, 9]]) {
      expect(fileLineBytes({ kind: 'file', path: 'a', base64: Buffer.from(bytes).toString('base64') })).toBe(bytes.length);
    }
  });

  it('names a path\'s folder as its first segment, and the project root for a root file', () => {
    expect(folderOfPath('api/src/a.ts')).toBe('api');
    expect(folderOfPath('package.json')).toBe('');
  });
});

describe('the snapshot rebuilt from the stream', () => {
  it('an empty project is an end line alone', () => {
    expect(snapshotFromFilesStream(encodeFilesLine({ kind: 'end', skipped: [], capped: 0 }))).toEqual({ files: {}, binary: {}, skipped: [], capped: 0 });
  });

  it('puts text in files, other bytes in binary, and the end line\'s skipped and capped on the snapshot, in stream order', () => {
    const lines: FilesLine[] = [plan, text, binary, { kind: 'file', path: 'c.txt', content: 'c' }, end];
    const snapshot = snapshotFromFilesStream(lines.map(encodeFilesLine).join(''));
    expect(snapshot).toEqual({ files: { 'a.txt': text.content, 'c.txt': 'c' }, binary: { 'b.bin': binary.base64 }, skipped: ['big.txt'], capped: 3 });
    expect(Object.keys(snapshot.files)).toEqual(['a.txt', 'c.txt']);
  });

  it('a stream with no end line was cut short and is an error, not a smaller project', () => {
    expect(() => snapshotFromFilesStream([plan, text].map(encodeFilesLine).join(''))).toThrow(/before its last line/);
    expect(createSnapshotBuilder().ended).toBe(false);
  });

  it('keeps a file named __proto__ as an own entry, as the single JSON answer did', () => {
    const snapshot = snapshotFromFilesStream([{ kind: 'file', path: '__proto__', content: 'x' }, { kind: 'end', skipped: [], capped: 0 }].map((line) => encodeFilesLine(line as FilesLine)).join(''));
    expect(Object.keys(snapshot.files)).toEqual(['__proto__']);
    expect(Object.getPrototypeOf(snapshot.files)).toBe(Object.prototype);
  });
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});
function project(files: Record<string, string | Uint8Array>): string {
  const made = tempProject(files);
  cleanups.push(made.cleanup);
  return realpathSync(made.dir);
}
async function linesOf(...args: Parameters<typeof streamProjectTree>): Promise<FilesLine[]> {
  const lines: FilesLine[] = [];
  for await (const line of streamProjectTree(...args)) lines.push(line);
  return lines;
}

describe('streamProjectTree', () => {
  const files = { 'a.txt': '1', 'api/x.ts': 'xx', 'api/y.ts': 'y', 'web/z.ts': 'zzz', 'web/logo.bin': new Uint8Array([0, 1, 2, 3]) };

  it('sends the plan first, each file in read order, then the end: totals counted before any content is read', async () => {
    const root = project(files);
    const lines = await linesOf(root);
    expect(lines.map((line) => line.kind)).toEqual(['plan', 'file', 'file', 'file', 'file', 'file', 'end']);
    expect(lines[0]).toEqual({
      kind: 'plan', root, totalFiles: 5, totalBytes: 11, skipped: [],
      folders: [
        { path: '', files: 1, bytes: 1, usedBy: [] },
        { path: 'api', files: 2, bytes: 3, usedBy: [] },
        { path: 'web', files: 2, bytes: 7, usedBy: [] },
      ],
    });
    expect(lines.slice(1, 6).map((line) => (line as { path: string }).path)).toEqual(['a.txt', 'api/x.ts', 'api/y.ts', 'web/logo.bin', 'web/z.ts']);
    expect(lines[4]).toEqual({ kind: 'file', path: 'web/logo.bin', base64: Buffer.from([0, 1, 2, 3]).toString('base64') });
    expect(lines[6]).toEqual({ kind: 'end', skipped: [], capped: 0 });
  });

  it('names the services that read each folder from the plan context it is given', async () => {
    const root = project(files);
    const context: PlanContext = { root: 'C:/the/project', usedBy: (folder) => (folder === 'api' ? ['api', 'migrate'] : []), skipped: ['node_modules', '.git'] };
    const lines = await linesOf(root, undefined, undefined, [], undefined, undefined, context);
    expect(lines[0]).toMatchObject({ kind: 'plan', root: 'C:/the/project', skipped: ['node_modules', '.git'] });
    expect((lines[0] as { folders: { path: string; usedBy: string[] }[] }).folders.map((folder) => [folder.path, folder.usedBy])).toEqual([['', []], ['api', ['api', 'migrate']], ['web', []]]);
  });

  it('counts only what will be sent: oversize files are skipped and files past the cap are capped, both on the end line', async () => {
    const root = project({ 'a.txt': 'a', 'big.txt': 'x'.repeat(50), 'c.txt': 'c', 'd.txt': 'd' });
    const lines = await linesOf(root, { maxFiles: 2, maxFileBytes: 10, maxTotalBytes: 100 });
    expect(lines[0]).toMatchObject({ kind: 'plan', totalFiles: 2, totalBytes: 2 });
    expect(lines[lines.length - 1]).toEqual({ kind: 'end', skipped: ['big.txt'], capped: 1 });
  });

  it('an empty project is a plan of nothing and an end', async () => {
    const root = project({});
    expect(await linesOf(root)).toEqual([
      { kind: 'plan', root, totalFiles: 0, totalBytes: 0, folders: [], skipped: [] },
      { kind: 'end', skipped: [], capped: 0 },
    ]);
  });

  it('regression: the snapshot rebuilt from the stream equals the one readProjectTree gives, and the old shape, for the same tree', async () => {
    const root = project({ ...files, 'big.txt': 'x'.repeat(50), '.gitignore': 'ignored.txt\n', 'ignored.txt': 'no', 'node_modules/p/i.js': 'no' });
    const limits = { maxFiles: 100, maxFileBytes: 20, maxTotalBytes: 1_000 };
    const wire = (await linesOf(root, limits)).map(encodeFilesLine).join('');
    const rebuilt = snapshotFromFilesStream(wire);
    expect(rebuilt).toEqual(await readProjectTree(root, limits));
    expect(rebuilt).toEqual({
      files: { '.gitignore': 'ignored.txt\n', 'a.txt': '1', 'api/x.ts': 'xx', 'api/y.ts': 'y', 'web/z.ts': 'zzz' },
      binary: { 'web/logo.bin': Buffer.from([0, 1, 2, 3]).toString('base64') },
      skipped: ['big.txt'],
      capped: 0,
    });
    expect(Object.keys(rebuilt.files)).toEqual(['.gitignore', 'a.txt', 'api/x.ts', 'api/y.ts', 'web/z.ts']);
  });

  it('regression: a `first` folder is still read before the rest, and its caps hold, in the stream', async () => {
    const root = project({ 'a/1.ts': '1', 'a/2.ts': '2', 'svc/x.ts': 'x', 'svc/y.ts': 'y', 'svc/z.ts': 'z' });
    const lines = await linesOf(root, { maxFiles: 4, maxFileBytes: 100, maxTotalBytes: 1_000 }, undefined, ['svc']);
    expect(lines.filter((line) => line.kind === 'file').map((line) => (line as { path: string }).path)).toEqual(['svc/x.ts', 'svc/y.ts', 'svc/z.ts', 'a/1.ts']);
    expect(lines[lines.length - 1]).toEqual({ kind: 'end', skipped: [], capped: 1 });
  });

  it('a project that cannot be read fails before the plan, so no line was sent', async () => {
    const root = project({ 'a.txt': 'a' });
    await expect(linesOf(`${root}/missing`)).rejects.toThrow();
  });
});
