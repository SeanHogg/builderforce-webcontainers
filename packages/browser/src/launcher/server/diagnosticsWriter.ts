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
  let current = root;
  for (const segment of relativeDir.split(/[\\/]/).filter(Boolean)) {
    if (segment === '..' || segment === '.') throw new Error(`The folder "${relativeDir}" is not inside the project.`);
    current = join(current, segment);
    const info = await lstat(current).catch(() => null);
    if (info === null) await mkdir(current);
    const real = await realpath(current);
    if (!isInside(root, real) || !(await stat(real)).isDirectory()) throw new Error(`The folder "${relativeDir}" is not inside the project.`);
    current = real;
  }
  return current;
}

export interface DiagnosticsWriter {
  /** Append `entry` as one JSON line to `launcher-<kind>.jsonl`; resolves false when the file is full (nothing written). */
  write(kind: string, entry: unknown): Promise<boolean>;
}

/** `root`: the project's real path. `directory`: where the diagnostics folder is now (read per write: the manifest may change). */
export function createDiagnosticsWriter(root: string, directory: () => string): DiagnosticsWriter {
  return {
    async write(kind, entry) {
      if (!KIND.test(kind)) throw new Error(`"${kind}" is not a diagnostics kind.`);
      const dir = await ensureContainedDirectory(root, directory());
      const file = join(dir, `launcher-${kind}.jsonl`);
      const existing = await lstat(file).catch(() => null);
      if (existing?.isSymbolicLink()) throw new Error(`The diagnostics file "${file}" is a link.`);
      if ((existing?.size ?? 0) >= MAX_LOG_BYTES) return false;
      await appendFile(file, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
      return true;
    },
  };
}
