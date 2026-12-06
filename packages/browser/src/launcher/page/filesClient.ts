/**
 * Reading the files stream (`filesStream.ts`) on the page: lines are parsed as chunks arrive and the same
 * `ProjectSnapshot` the page always booted from is rebuilt, while the plan and the progress go to the caller as they
 * happen. A stream that stops without its `end` line was cut short and is an error, never a smaller project.
 */
import { createFilesLineParser, createSnapshotBuilder, fileLineBytes, folderOfPath, type FilesLine } from '../filesStream.js';
import type { ProjectSnapshot } from '../protocol.js';
import type { FilesPlan, FilesProgress, FilesScan } from './launchProgress.js';

/** Progress is reported at most this often ... */
export const PROGRESS_MIN_INTERVAL_MS = 100;
/** ... and only once the share of files read has moved by this much (both must hold; the last report is sent regardless). */
export const PROGRESS_MIN_FRACTION = 0.01;

export interface FilesReadHandlers {
  onProgress?: (progress: FilesProgress) => void;
  onPlan?: (plan: FilesPlan) => void;
  /** What the launcher has found so far while it walks the tree, before the plan (throttled by the server). */
  onScan?: (scan: FilesScan) => void;
  /** The clock in milliseconds (tests). */
  now?: () => number;
}

/** Read `response`'s body (the files stream) into the snapshot; progress and plan go to the handlers. */
export async function readFilesStream(response: Response, handlers: FilesReadHandlers = {}): Promise<ProjectSnapshot> {
  const { onProgress, onPlan, onScan, now = () => Date.now() } = handlers;
  const parser = createFilesLineParser();
  const builder = createSnapshotBuilder({ expectPlan: true });
  let planned: FilesPlan | undefined;
  const progress: FilesProgress = { files: 0, bytes: 0, folder: '', path: '' };
  let reportedAt = now();
  let reportedFraction = 0;

  const consume = (line: FilesLine): void => {
    builder.add(line);
    if (line.kind === 'scan') {
      const { kind: _kind, ...scan } = line;
      onScan?.(scan);
    } else if (line.kind === 'plan') {
      const { kind: _kind, ...plan } = line;
      planned = plan;
      onPlan?.(plan);
    } else if (line.kind === 'file') {
      progress.files++;
      progress.bytes += fileLineBytes(line);
      progress.folder = folderOfPath(line.path);
      progress.path = line.path;
      const fraction = planned && planned.totalFiles > 0 ? progress.files / planned.totalFiles : 0;
      const at = now();
      if (onProgress && at - reportedAt >= PROGRESS_MIN_INTERVAL_MS && (!planned || fraction - reportedFraction >= PROGRESS_MIN_FRACTION)) {
        reportedAt = at;
        reportedFraction = fraction;
        onProgress({ ...progress });
      }
    }
  };

  if (response.body) {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      for (const line of parser.push(value)) consume(line);
    }
  } else {
    for (const line of parser.push(await response.text())) consume(line);
  }
  for (const line of parser.finish()) consume(line);
  if (!builder.ended) throw new Error('The project files stream ended before its last line; the project was not fully sent.');
  onProgress?.({ ...progress });
  return builder.snapshot();
}
