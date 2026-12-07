/**
 * A process's `Promise`: a subclass of the native one that runs each EXPLICIT reaction
 * (`then`, and so `catch`/`finally`) in the async-context frame that was current when the
 * reaction was registered.
 *
 * The native `Promise` and its prototype are never touched, and the class belongs to one
 * {@link AsyncContext}, so runtimes sharing a realm do not see each other's frames.
 *
 * What it covers: every reaction registered through this class. Code lowered to a generator
 * runner that awaits through `ctx.Promise` therefore resumes each continuation in the frame
 * of its own `await`. What it cannot cover: a native `async` function's own `await`, which
 * resumes through the engine's intrinsic promise and never calls this `then` with the
 * continuation.
 */
import type { AsyncContext } from './asyncContext.js';

// The host's native `Promise`, captured once at load (as the timers capture theirs): a worker that
// re-initialises its globals must not make a later runtime subclass another runtime's `Promise`.
const Native = Promise;

export function createContextPromise(context: AsyncContext): PromiseConstructor {
  const ordinaryHasInstance = (target: object, value: unknown): boolean => Function.prototype[Symbol.hasInstance].call(target, value);
  const bindReaction = <F>(reaction: F): F => (typeof reaction === 'function' ? context.bind(reaction as never) : reaction);

  class ContextPromise<T> extends Native<T> {
    then<R1 = T, R2 = never>(onFulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null, onRejected?: ((reason: any) => R2 | PromiseLike<R2>) | null): Promise<R1 | R2> {
      return super.then(bindReaction(onFulfilled), bindReaction(onRejected));
    }

    // Guest code asks `asyncFn() instanceof Promise`, and a native promise is not on this class's
    // prototype chain; a subclass of this class is still judged by its own prototype.
    static [Symbol.hasInstance](value: unknown): boolean {
      return ordinaryHasInstance(this === ContextPromise ? Native : this, value);
    }
  }
  return ContextPromise as unknown as PromiseConstructor;
}
