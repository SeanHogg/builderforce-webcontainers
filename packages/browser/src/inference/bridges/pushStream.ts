/**
 * Callback-to-async-iterable adapter for engine bridges.
 *
 * wllama reports tokens through an `onNewToken` callback while a single
 * `createCompletion()` promise runs; the backend port wants an
 * `AsyncIterable<string>`. `pushStream` is the queue between the two.
 */

export interface PushStream<T> {
  push(value: T): void;
  /** No more values; the iterator drains the queue then finishes. */
  end(): void;
  /** The producer failed; the iterator drains the queue then throws. */
  fail(error: unknown): void;
  /** Single-consumer iterable. `onClose` runs if the consumer stops early. */
  iterate(onClose?: () => void): AsyncIterable<T>;
}

export function createPushStream<T>(): PushStream<T> {
  const queue: T[] = [];
  let wake: (() => void) | undefined;
  let finished = false;
  let failure: { error: unknown } | undefined;

  const notify = () => {
    const w = wake;
    wake = undefined;
    w?.();
  };

  return {
    push(value) {
      if (finished) return;
      queue.push(value);
      notify();
    },
    end() {
      finished = true;
      notify();
    },
    fail(error) {
      if (finished) return;
      failure = { error };
      finished = true;
      notify();
    },
    iterate(onClose) {
      return (async function* () {
        try {
          for (;;) {
            while (queue.length) yield queue.shift() as T;
            if (failure) throw failure.error;
            if (finished) return;
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
        } finally {
          if (!finished) {
            finished = true;
            queue.length = 0;
            onClose?.();
          }
        }
      })();
    },
  };
}
