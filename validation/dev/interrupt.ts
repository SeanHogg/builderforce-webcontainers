// Ctrl+C handling of a one-shot run. The first signal aborts `signal` (the run unwinds, every `finally` closes its launcher, page
// and browser) and the process then leaves with 130 through `exitCodeFor`; a second signal gives up waiting and exits at once.

export const INTERRUPTED = 130;

export interface Interrupt {
  signal: AbortSignal;
  /** The process exit code: 130 once interrupted, else `code`. */
  exitCodeFor(code: number): number;
}

export function createInterrupt(deps: {
  /** Registers the handler for the interrupt signal (`process.on('SIGINT', …)`). */
  onSignal(handler: () => void): void;
  exit(code: number): void;
  log?(message: string): void;
}): Interrupt {
  const controller = new AbortController();
  deps.onSignal(() => {
    if (controller.signal.aborted) return deps.exit(INTERRUPTED);
    deps.log?.('[dev] interrupted: closing (Ctrl+C again to force)');
    controller.abort();
  });
  return { signal: controller.signal, exitCodeFor: (code) => (controller.signal.aborted ? INTERRUPTED : code) };
}
