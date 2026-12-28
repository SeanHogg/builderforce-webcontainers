/**
 * Apply a pnpm patch (`pnpm patch-commit` output, a git-style unified diff with `a/` and `b/` paths relative to the
 * package root) to an unpacked package. Modified, added, deleted and renamed files; several files and several hunks
 * per file; `\ No newline at end of file`. A hunk's context must match exactly: it is looked for at the line its
 * header names (shifted by what earlier hunks added or removed) and then anywhere after the previous hunk, as
 * `patch` does without fuzz. A hunk that matches nowhere is a {@link PatchError} naming the patch, the file and the
 * hunk; nothing of the patch is written then. CRLF in the patch file (a Windows checkout) is read as LF, and a file
 * that uses CRLF keeps it.
 */
import { join } from '../paths.js';
import type { VirtualFileSystem } from '../vfs.js';

export interface HunkLine {
  op: ' ' | '-' | '+';
  text: string;
}

export interface Hunk {
  /** The `@@ -a,b +c,d @@` line, for error messages. */
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: HunkLine[];
  /** The old side's last line has no newline (`\ No newline at end of file` after a `-` or ` ` line). */
  oldNoNewline: boolean;
  /** The new side's last line has no newline. */
  newNoNewline: boolean;
}

export interface FilePatch {
  kind: 'modify' | 'add' | 'delete' | 'rename';
  /** The file before (relative to the package root); absent for an added file. */
  oldPath?: string;
  /** The file after; absent for a deleted file. */
  newPath?: string;
  hunks: Hunk[];
}

/** A patch that does not parse or does not apply. */
export class PatchError extends Error {
  constructor(
    readonly patch: string,
    readonly file: string | undefined,
    readonly detail: string,
  ) {
    super(`patch ${patch}${file ? `, ${file}` : ''}: ${detail}`);
    this.name = 'PatchError';
  }
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const NO_NEWLINE = '\\ No newline at end of file';

/** `a/dist/x.js` → `dist/x.js`; `/dev/null` → undefined. Strips quotes and a tab-separated timestamp. */
function pathOf(raw: string, prefix: 'a/' | 'b/'): string | undefined {
  let path = raw.split('\t')[0]!.trim();
  if (path.startsWith('"') && path.endsWith('"')) path = path.slice(1, -1);
  if (path === '/dev/null') return undefined;
  return path.startsWith(prefix) ? path.slice(2) : path;
}

/** Parse a unified diff into per-file patches. `name` labels errors. */
export function parsePatch(text: string, name = 'patch'): FilePatch[] {
  const lines = text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
  type Parsing = FilePatch & { gitOld?: string; gitNew?: string; dashes?: boolean };
  const files: Parsing[] = [];
  const start = (): Parsing => {
    const section: Parsing = { kind: 'modify', hunks: [] };
    files.push(section);
    return section;
  };
  let file: Parsing | undefined = files.at(-1);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.startsWith('diff --git ')) {
      const current = (file = start());
      const match = /^diff --git ("?a\/.+?"?) ("?b\/.+"?)$/.exec(line);
      if (match) {
        current.gitOld = pathOf(match[1]!, 'a/');
        current.gitNew = pathOf(match[2]!, 'b/');
      }
      i++;
      continue;
    }
    if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
      // The `---`/`+++` pair of the section `diff --git` opened, or (a plain unified diff) a new file section.
      const current = (file = file && !file.hunks.length && !file.dashes ? file : start());
      current.dashes = true;
      const oldPath = pathOf(line.slice(4), 'a/');
      const newPath = pathOf(lines[i + 1]!.slice(4), 'b/');
      if (oldPath === undefined) current.kind = 'add';
      else if (newPath === undefined) current.kind = 'delete';
      if (current.kind !== 'rename') {
        current.oldPath = oldPath;
        current.newPath = newPath;
      }
      i += 2;
      continue;
    }
    if (file && line.startsWith('new file mode')) file.kind = 'add';
    else if (file && line.startsWith('deleted file mode')) file.kind = 'delete';
    else if (file && line.startsWith('rename from ')) {
      file.kind = 'rename';
      file.oldPath = line.slice('rename from '.length);
    } else if (file && line.startsWith('rename to ')) {
      file.kind = 'rename';
      file.newPath = line.slice('rename to '.length);
    } else if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      throw new PatchError(name, file?.newPath ?? file?.gitNew, 'binary diffs are not supported');
    } else if (line.startsWith('@@')) {
      if (!file) throw new PatchError(name, undefined, `a hunk before any file header (line ${i + 1})`);
      i = readHunk(lines, i, file, name);
      continue;
    }
    i++;
  }
  for (const f of files) {
    if (f.kind === 'add') f.newPath ??= f.gitNew;
    else if (f.kind === 'delete') f.oldPath ??= f.gitOld;
    else {
      f.oldPath ??= f.gitOld;
      f.newPath ??= f.gitNew ?? f.oldPath;
    }
    if (f.kind === 'add') delete f.oldPath;
    if (f.kind === 'delete') delete f.newPath;
    delete f.gitOld;
    delete f.gitNew;
    delete f.dashes;
    if (f.kind === 'modify' && f.oldPath !== f.newPath && f.oldPath && f.newPath) f.kind = 'rename';
    if (!(f.oldPath ?? f.newPath)) throw new PatchError(name, undefined, 'a file section names no file');
  }
  return files;
}

/** Read the hunk at `lines[at]` into `file`; the index after it. */
function readHunk(lines: string[], at: number, file: FilePatch, name: string): number {
  const header = lines[at]!;
  const match = HUNK.exec(header);
  const where = file.newPath ?? file.oldPath;
  if (!match) throw new PatchError(name, where, `malformed hunk header "${header}"`);
  const hunk: Hunk = {
    header: match[0],
    oldStart: Number(match[1]),
    oldLines: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newLines: match[4] === undefined ? 1 : Number(match[4]),
    lines: [],
    oldNoNewline: false,
    newNoNewline: false,
  };
  let oldLeft = hunk.oldLines;
  let newLeft = hunk.newLines;
  let i = at + 1;
  let last: HunkLine | undefined;
  while (i < lines.length && (oldLeft > 0 || newLeft > 0 || lines[i] === NO_NEWLINE)) {
    const line = lines[i]!;
    if (line === NO_NEWLINE) {
      if (last?.op !== '+') hunk.oldNoNewline = true;
      if (last?.op !== '-') hunk.newNoNewline = true;
      i++;
      continue;
    }
    // An editor may strip the single space of an empty context line.
    const op = line === '' ? ' ' : line[0];
    if (op !== ' ' && op !== '-' && op !== '+') break;
    last = { op, text: line.slice(1) };
    hunk.lines.push(last);
    if (op !== '+') oldLeft--;
    if (op !== '-') newLeft--;
    i++;
  }
  if (oldLeft !== 0 || newLeft !== 0) throw new PatchError(name, where, `hunk ${hunk.header} is truncated: its line counts do not match its lines`);
  file.hunks.push(hunk);
  return i;
}

/** One line of a file, with its own line ending (a file may mix `\n` and `\r\n`). */
interface Row {
  text: string;
  eol: string;
}

interface Lines {
  rows: Row[];
  /** The file's line ending (its first): what added lines get. */
  eol: string;
  finalNewline: boolean;
}

function splitLines(content: string): Lines {
  const rows: Row[] = [];
  const ending = /\r?\n/g;
  let start = 0;
  for (let match = ending.exec(content); match; match = ending.exec(content)) {
    rows.push({ text: content.slice(start, match.index), eol: match[0] });
    start = match.index + match[0].length;
  }
  const eol = rows[0]?.eol ?? '\n';
  const finalNewline = start === content.length && rows.length > 0;
  if (start < content.length) rows.push({ text: content.slice(start), eol });
  return { rows, eol, finalNewline };
}

const matchesAt = (rows: readonly Row[], old: readonly string[], at: number): boolean =>
  at >= 0 && at + old.length <= rows.length && old.every((text, k) => rows[at + k]!.text === text);

/** Prefer the exact offset. On drift, use a linear prefix search even for repeated lines.
 * Equidistant matches prefer the later one, as in the original outward search. */
function hunkOffset(rows: readonly Row[], old: readonly string[], expected: number, floor: number, atEnd: boolean): number {
  const last = rows.length - old.length;
  if (last < floor) return -1;
  if (atEnd) return matchesAt(rows, old, last) ? last : -1;
  if (!old.length) return Math.max(floor, Math.min(expected, last));
  if (expected >= floor && matchesAt(rows, old, expected)) return expected;

  const prefix = new Uint32Array(old.length);
  let matched = 0;
  for (let i = 1; i < old.length; i++) {
    while (matched && old[i] !== old[matched]) matched = prefix[matched - 1]!;
    if (old[i] === old[matched]) matched++;
    prefix[i] = matched;
  }
  let best = -1;
  matched = 0;
  for (let i = floor; i < rows.length; i++) {
    const text = rows[i]!.text;
    while (matched && text !== old[matched]) matched = prefix[matched - 1]!;
    if (text === old[matched]) matched++;
    if (matched !== old.length) continue;
    const at = i + 1 - matched;
    if (best < 0 || Math.abs(at - expected) <= Math.abs(best - expected)) best = at;
    if (at >= expected) break;
    matched = prefix[matched - 1]!;
  }
  return best;
}

/**
 * Apply one file's hunks to `content` (undefined: the file does not exist). The new content, or undefined when the
 * patch deletes the file.
 */
export function applyFilePatch(content: string | undefined, file: FilePatch, name = 'patch'): string | undefined {
  const where = file.newPath ?? file.oldPath;
  if (file.kind === 'add' && content !== undefined && content !== '') throw new PatchError(name, where, 'the patch adds this file, but the package already has it');
  if (file.kind !== 'add' && content === undefined) throw new PatchError(name, where, 'the package has no such file');
  const source = splitLines(content ?? '');
  const out = [...source.rows];
  let finalNewline = source.finalNewline;
  let delta = 0; // lines added minus removed by the hunks applied so far
  let floor = 0; // a hunk applies after the previous one
  for (const [index, hunk] of file.hunks.entries()) {
    const old = hunk.lines.filter((l) => l.op !== '+').map((l) => l.text);
    const expected = (hunk.oldLines === 0 ? hunk.oldStart : hunk.oldStart - 1) + delta;
    const fail = (detail: string) => new PatchError(name, where, `hunk ${index + 1} (${hunk.header}) does not apply: ${detail}`);
    // `\ No newline at end of file` on the old side: the hunk's last old line is the file's last line.
    const at = hunkOffset(out, old, expected, floor, hunk.oldNoNewline);
    if (at < 0) {
      const firstDiff = expected < 0 ? -1 : old.findIndex((text, k) => out[expected + k]?.text !== text);
      if (firstDiff < 0 && expected >= floor) throw fail('the patch says its last line ends the file, but more lines follow it');
      const row = out[expected + firstDiff];
      throw fail(firstDiff < 0 ? 'it overlaps the hunk before it' : `line ${expected + firstDiff + 1} is ${row === undefined ? 'past the end of the file' : JSON.stringify(row.text)}, the hunk expects ${JSON.stringify(old[firstDiff])}`);
    }
    const reachesEnd = at + old.length === out.length;
    if (hunk.oldNoNewline && finalNewline) throw fail('the patch says the file has no newline at its end, but it has one');
    // Context lines keep their own line endings; added lines take the file's.
    let k = at;
    const replaced = hunk.lines.flatMap((line): Row[] => (line.op === '-' ? (k++, []) : line.op === ' ' ? [out[k++]!] : [{ text: line.text, eol: source.eol }]));
    out.splice(at, old.length, ...replaced);
    // The file's last line is now the hunk's last new line (its newline as the hunk says), or, when the hunk only
    // removed the end, a line that was followed by another and so ends with a newline.
    if (reachesEnd && (replaced.length || old.length)) finalNewline = replaced.length ? !hunk.newNoNewline : true;
    delta += replaced.length - old.length;
    floor = at + replaced.length;
  }
  if (file.kind === 'delete') {
    if (out.length) throw new PatchError(name, where, 'the patch deletes this file, but its content differs from what the patch removes');
    return undefined;
  }
  return out.map((row, i) => row.text + (i < out.length - 1 || finalNewline ? row.eol : '')).join('');
}

/**
 * Apply the patch `text` (labelled `name` in errors) to the package unpacked at `dir`. Every file is patched in
 * memory first: a hunk that does not apply throws before anything is written.
 */
export function applyPatch(fs: VirtualFileSystem, dir: string, text: string, name: string): void {
  const files = parsePatch(text, name);
  if (!files.length) throw new PatchError(name, undefined, 'it holds no file changes');
  const writes = new Map<string, string | undefined>();
  const current = (path: string) => (writes.has(path) ? writes.get(path) : fs.isFile(join(dir, path)) ? fs.readText(join(dir, path)) : undefined);
  for (const file of files) {
    for (const path of [file.oldPath, file.newPath]) if (path && path.split('/').includes('..')) throw new PatchError(name, path, 'the path leaves the package');
    const result = applyFilePatch(current((file.oldPath ?? file.newPath)!), file, name);
    if (file.kind === 'rename') writes.set(file.oldPath!, undefined);
    if (file.newPath) writes.set(file.newPath, result);
    else writes.set(file.oldPath!, undefined);
  }
  for (const [path, content] of writes) {
    if (content === undefined) fs.rm(join(dir, path));
    else fs.writeFile(join(dir, path), content);
  }
}
