/**
 * Hand a process Worker its file system: the one place a `start` or `prime`
 * message (the only ones that carry a snapshot) is posted. A structured-clone
 * failure (`DataCloneError`: "out of memory" on a large project) would otherwise
 * surface as a bare browser error naming neither the cause nor the size.
 */
import { formatBytes } from '@seanhogg/builderforce-webcontainers-core';
import type { WorkerLike } from './processHost.js';
import type { HostToWorker } from './protocol.js';
import { snapshotBytes } from './blobPack.js';

/** The error for a snapshot that could not be handed over; the browser's own error is its `cause`. */
export function handOverError(bytes: number, cause: unknown): Error {
  const reason = cause instanceof Error ? cause.message : String(cause);
  return new Error(`Could not hand the project files (${formatBytes(bytes)}) to a new process: ${reason}`, { cause });
}

/** Post `message` (a `start` or `prime`); a failure runs `onFail` (the caller frees what it set up) and throws {@link handOverError}. */
export function handOver(worker: WorkerLike, message: Extract<HostToWorker, { type: 'start' | 'prime' }>, onFail?: () => void): void {
  try {
    worker.postMessage(message);
  } catch (error) {
    onFail?.();
    throw handOverError(snapshotBytes(message.snapshot), error);
  }
}
