// The console's y/N question, through its one readline. A question that readline can no longer answer (the prompt closed, or the
// running command was interrupted) resolves false instead of hanging: `rl.question` never calls back once readline is closed.

/** The slice of a readline `Interface` the question needs. */
export interface ReadlineLike {
  question(query: string, options: { signal: AbortSignal }, callback: (answer: string) => void): void;
  once(event: 'close', listener: () => void): unknown;
  off(event: 'close', listener: () => void): unknown;
}

export function createConfirm(rl: ReadlineLike, commandSignal: () => AbortSignal | undefined = () => undefined): (question: string) => Promise<boolean> {
  return (question) =>
    new Promise<boolean>((resolve) => {
      const controller = new AbortController();
      const abort = () => controller.abort();
      const external = commandSignal();
      rl.once('close', abort);
      external?.addEventListener('abort', abort, { once: true });
      const settle = (value: boolean) => {
        rl.off('close', abort);
        external?.removeEventListener('abort', abort);
        resolve(value);
      };
      controller.signal.addEventListener('abort', () => settle(false), { once: true });
      if (external?.aborted) return abort();
      try {
        rl.question(`${question} [y/N] `, { signal: controller.signal }, (answer) => settle(/^y(es)?$/i.test(answer.trim())));
      } catch {
        settle(false); // readline already closed
      }
    });
}
