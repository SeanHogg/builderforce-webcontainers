/**
 * The wire format of `/__bf/files`: newline-delimited JSON, one {@link FilesLine} per line — optional `scan` lines
 * (progress of the walk, ignored by the snapshot), then a `plan`
 * (what is coming, so the page can show progress), then one `file` per project file as it was read, then
 * an `end` carrying what was left out. The ONE module that writes a line, reads lines back (incrementally,
 * whatever the chunking) and rebuilds the {@link ProjectSnapshot} the page boots from; the server and the page both
 * import it, and nothing else spells this format.
 */
import type { FilesPlan, FilesScan } from './page/launchProgress.js';
import type { ProjectSnapshot } from './protocol.js';

/** The first line: everything the snapshot is going to send, counted before any file is read. */
export type FilesPlanLine = { kind: 'plan' } & FilesPlan;

/** One project file: UTF-8 text in `content`, any other bytes in `base64`. */
export type FilesFileLine = { kind: 'file'; path: string } & ({ content: string } | { base64: string });

/** The last line: what the read left out (`ProjectSnapshot.skipped` and `.capped`). A stream that stops without it was cut short. */
export type FilesEndLine = { kind: 'end'; skipped: string[]; capped: number };

/** Before the plan, while the tree is walked: what has been found so far (throttled). Never part of the snapshot. */
export type FilesScanLine = { kind: 'scan' } & FilesScan;

export type FilesLine = FilesScanLine | FilesPlanLine | FilesFileLine | FilesEndLine;

/** The content type of the stream. */
export const FILES_CONTENT_TYPE = 'application/x-ndjson; charset=utf-8';

/** One line as written to the wire, newline included. */
export function encodeFilesLine(line: FilesLine): string {
  return `${JSON.stringify(line)}\n`;
}

/** The bytes a file line carries (its text as UTF-8, or its base64 decoded): what the plan counted for the file. */
export function fileLineBytes(line: FilesFileLine): number {
  if ('content' in line) return new TextEncoder().encode(line.content).byteLength;
  const padding = line.base64.endsWith('==') ? 2 : line.base64.endsWith('=') ? 1 : 0;
  return Math.floor((line.base64.length * 3) / 4) - padding;
}

/** The project folder a path belongs to: its first segment, or `''` for a file at the project root (`PlannedFolder.path`). */
export function folderOfPath(path: string): string {
  const slash = path.indexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

function parseLine(text: string): FilesLine {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`The files stream has a line that is not JSON: ${text.slice(0, 80)}`);
  }
  const kind = (value as { kind?: unknown } | null)?.kind;
  if (kind !== 'scan' && kind !== 'plan' && kind !== 'file' && kind !== 'end') throw new Error(`The files stream has a line of an unknown kind: ${text.slice(0, 80)}`);
  if (kind === 'file') {
    const file = value as { path?: unknown; content?: unknown; base64?: unknown };
    if (typeof file.path !== 'string' || (typeof file.content !== 'string' && typeof file.base64 !== 'string')) {
      throw new Error(`The files stream has a file line without a string path and a string content or base64: ${text.slice(0, 80)}`);
    }
  }
  return value as FilesLine;
}

/**
 * Incremental reader: `push` text as it arrives (a chunk may end anywhere, even mid-line) and get the lines it completed;
 * `finish` at the end of the stream returns a last line that had no trailing newline, and throws when text is left that is not one.
 */
export function createFilesLineParser(): { push(chunk: string): FilesLine[]; finish(): FilesLine[] } {
  /** The unfinished line, in pieces: joined only when its newline arrives, so each byte is scanned once however the chunks fall. */
  let pending: string[] = [];
  const take = (): string => {
    const text = pending.length === 1 ? pending[0]! : pending.join('');
    pending = [];
    return text;
  };
  return {
    push(chunk) {
      const lines: FilesLine[] = [];
      let start = 0;
      for (let newline = chunk.indexOf('\n'); newline >= 0; newline = chunk.indexOf('\n', start)) {
        pending.push(chunk.slice(start, newline));
        start = newline + 1;
        const text = take();
        if (text.trim() !== '') lines.push(parseLine(text));
      }
      if (start < chunk.length) pending.push(chunk.slice(start));
      return lines;
    },
    finish() {
      const rest = take().trim();
      return rest === '' ? [] : [parseLine(rest)];
    },
  };
}

/** `record[key] = value` as an own property, even for a file named `__proto__` (a plain assignment would be dropped), as `JSON.parse` of the old single answer did. */
function setOwn(record: Record<string, string>, key: string, value: string): void {
  if (key === '__proto__') Object.defineProperty(record, key, { value, enumerable: true, writable: true, configurable: true });
  else record[key] = value;
}

/**
 * Rebuilds the {@link ProjectSnapshot} from the lines, in the order they arrive (the snapshot's key order is the stream's).
 * `scan` lines are progress, not content, and are ignored. A line after `end`, a second `plan`, or (with `expectPlan`) a
 * `file` before the plan is a broken stream and throws.
 */
export function createSnapshotBuilder(options: { expectPlan?: boolean } = {}): { add(line: FilesLine): void; readonly ended: boolean; snapshot(): ProjectSnapshot } {
  const snapshot: ProjectSnapshot = { files: {}, binary: {}, skipped: [], capped: 0 };
  let planned = false;
  let ended = false;
  return {
    add(line) {
      if (ended) throw new Error(`The files stream has a ${line.kind} line after its end line.`);
      if (line.kind === 'plan') {
        if (planned) throw new Error('The files stream has a second plan line.');
        planned = true;
      } else if (line.kind === 'file') {
        if (options.expectPlan && !planned) throw new Error('The files stream has a file line before its plan line.');
        if ('content' in line) setOwn(snapshot.files, line.path, line.content);
        else setOwn(snapshot.binary, line.path, line.base64);
      } else if (line.kind === 'end') {
        for (const path of line.skipped) snapshot.skipped.push(path);
        snapshot.capped += line.capped;
        ended = true;
      }
    },
    get ended() {
      return ended;
    },
    snapshot: () => snapshot,
  };
}

/** The snapshot of a whole stream's text; throws when it has no `end` line (cut short). */
export function snapshotFromFilesStream(text: string): ProjectSnapshot {
  const parser = createFilesLineParser();
  const builder = createSnapshotBuilder();
  for (const line of [...parser.push(text), ...parser.finish()]) builder.add(line);
  if (!builder.ended) throw new Error('The files stream ended before its last line.');
  return builder.snapshot();
}
