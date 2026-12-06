/**
 * What a Worker's `error` event says about why it failed, as one line for a log: the message, the error's stack, and the
 * script location (`filename:lineno:colno`, the failing module) when the event carries them. A browser sometimes ends a
 * Worker with none of these (it ran out of memory, or its script did not load); that is said plainly rather than as a bare
 * "failed", so the report never hides that the cause was not given.
 */

/** The parts of an `ErrorEvent` a failure is described from; every one optional (a relayed failure is only a message). */
export interface WorkerFailureEvent {
  message?: string;
  error?: unknown;
  filename?: string;
  lineno?: number;
  colno?: number;
}

/** Said when the browser gave no message, no stack and no location. */
export const NO_FAILURE_DETAIL = 'the browser ended the Worker without a message, stack or location (it may have run out of memory, or its script failed to load)';

/** `event` as one description: message, then stack, then where. */
export function describeWorkerFailure(event: WorkerFailureEvent | null | undefined): string {
  const message = (event?.message ?? '').trim();
  const error = event?.error;
  const stack = error instanceof Error ? error.stack ?? '' : typeof error === 'string' ? error : '';
  const errorText = error instanceof Error ? `${error.name}: ${error.message}` : '';
  const where = event?.filename ? `${event.filename}${event.lineno ? `:${event.lineno}${event.colno ? `:${event.colno}` : ''}` : ''}` : '';
  const parts: string[] = [];
  if (message) parts.push(message);
  else if (errorText) parts.push(errorText);
  // The stack repeats its message on its first line in V8; keep only what it adds.
  const frames = stack.split('\n').filter((line, at) => !(at === 0 && (line === errorText || message.endsWith(line)))).join('\n').replace(/^\n+|\s+$/g, ''); // keeps the frames' own indentation
  if (frames) parts.push(frames);
  if (where && !frames.includes(where)) parts.push(`at ${where}`);
  return parts.length > 0 ? parts.join('\n') : NO_FAILURE_DETAIL;
}
