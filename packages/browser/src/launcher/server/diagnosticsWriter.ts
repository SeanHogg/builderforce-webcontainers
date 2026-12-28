/**
 * The ONE writer of the launcher's diagnostics folder (`paths.diagnostics`, default
 * `.builderforce/diagnostics`): every report the page POSTs (`/__bf/report`) and every
 * launcher failure is appended here as one JSON line per entry, to `launcher-<kind>.jsonl`.
 *
 * The folder is project-relative and is created only while every directory on the way
 * is a real directory INSIDE the project: a `.builderforce` that is a link out of the
 * project is refused, never followed, and nothing is created outside. A file over
 * {@link MAX_LOG_BYTES} stops growing (the caller is told once).
 */
import { appendFile, lstat, mkdir, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { isInside } from '../../shared/containedFile.js';

/** A diagnostics file stops growing here. */
export const MAX_LOG_BYTES = 5 * 1024 * 1024;

const KIND = /^[a-z][a-z0-9-]{0,31}$/;

/** `relativeDir` under `root` (its real path), created segment by segment; throws when any part leaves the project or is not a directory. */
export async function ensureContainedDirectory(root: string, relativeDir: string): Promise<string> {
  const segments = relativeDir.split(/[\\/]/).filter(Boolean);
  const invalid = () => new Error(`The folder "${relativeDir}" is not inside the project.`);
  if (segments.some((part) => part === '..' || part === '.')) throw invalid();
  if (!segments.length) return root;

  // Verify each parent before creating its child. Never use recursive mkdir through an unchecked link.
  async function descend(parent: string, index: number): Promise<string> {
    const path = join(parent, segments[index]!);
    if (!isInside(root, path)) throw invalid();
    let info;
    try {
      info = await lstat(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      try {
        await mkdir(path);
      } catch (creationError) {
        if ((creationError as NodeJS.ErrnoException).code !== 'EEXIST') throw creationError;
      }
      info = await lstat(path);
    }
    const real = await realpath(path);
    if (!isInside(root, real) || !(info.isSymbolicLink() ? await stat(real) : info).isDirectory()) throw invalid();
    return index + 1 === segments.length ? real : descend(real, index + 1);
  }
  return descend(root, 0);
}

export interface DiagnosticsWriter {
  /** Append `entry` as one JSON line to `launcher-<kind>.jsonl`; resolves false when the file is full (nothing written). */
  write(kind: string, entry: unknown): Promise<boolean>;
}

/** `root`: the project's real path. `directory`: where the diagnostics folder is now (read per write: the manifest may change). */
export function createDiagnosticsWriter(root: string, directory: () => string): DiagnosticsWriter {
  interface Batch {
    lines: string[];
    written: Promise<number>;
  }
  const pending = new Map<string, Batch>();
  const flushing = new Map<string, Promise<number>>();

  async function flush(folder: string, kind: string, lines: string[]): Promise<number> {
    const dir = await ensureContainedDirectory(root, folder);
    const file = join(dir, `launcher-${kind}.jsonl`);
    const existing = await lstat(file).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (existing?.isSymbolicLink()) throw new Error(`The diagnostics file "${file}" is a link.`);
    let size = existing?.size ?? 0;
    let count = 0;
    for (const line of lines) {
      if (size >= MAX_LOG_BYTES) break;
      size += Buffer.byteLength(line);
      count++;
    }
    if (count) await appendFile(file, lines.slice(0, count).join(''), { encoding: 'utf8', mode: 0o600 });
    return count;
  }

  return {
    async write(kind, entry) {
      if (!KIND.test(kind)) throw new Error(`"${kind}" is not a diagnostics kind.`);
      const folder = directory();
      const key = kind + ':' + folder;
      const line = JSON.stringify(entry) + '\n';
      // Coalesce bursts while the previous append is in flight. Revalidate the directory on every flush.
      let batch = pending.get(key);
      if (!batch) {
        const lines: string[] = [];
        const previous = flushing.get(key) ?? Promise.resolve(0);
        const start = () => {
          pending.delete(key);
          return flush(folder, kind, lines);
        };
        const written = previous.then(start, start).finally(() => {
          if (flushing.get(key) === written) flushing.delete(key);
        });
        batch = { lines, written };
        pending.set(key, batch);
        flushing.set(key, written);
      }
      const index = batch.lines.push(line) - 1;
      return index < await batch.written;
    },
  };
}
