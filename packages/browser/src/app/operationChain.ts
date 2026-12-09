/**
 * `createOperationChain()`: runs operations one after another, in the order they were queued. An operation that
 * rejects rejects its own caller and does not stop the ones queued behind it. Used so a runtime's single-service
 * stop, start and restart never interleave (a start cannot slip in while a dependency closure is going down).
 *
 * An operation queued on an idle chain starts synchronously, inside `run`, so a caller that launches work and then
 * stops it in the same tick sees the launch already begun.
 */
export interface OperationChain {
  /** Queue `operation`; it starts once every earlier one has settled (at once when none is pending), and its result is the caller's. */
  run<T>(operation: () => Promise<T>): Promise<T>;
}

export function createOperationChain(): OperationChain {
  let tail: Promise<unknown> = Promise.resolve();
  let pending = 0;
  return {
    run<T>(operation: () => Promise<T>): Promise<T> {
      const idle = pending === 0;
      const previous = tail;
      pending += 1;
      // Registered before the operation runs: a run() issued from inside it (a listener firing synchronously) queues behind it.
      let release!: () => void;
      tail = new Promise<void>((resolve) => (release = resolve));
      let result: Promise<T>;
      if (idle) {
        try {
          result = Promise.resolve(operation());
        } catch (error) {
          result = Promise.reject(error);
        }
      } else {
        result = previous.then(operation);
      }
      // The next operation waits for this one to settle, never for it to succeed.
      const settled = () => {
        pending -= 1;
        release();
      };
      result.then(settled, settled);
      return result;
    },
  };
}
