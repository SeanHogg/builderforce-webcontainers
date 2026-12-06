/**
 * Adapts a PGlite instance to the scheduler's `Engine`, flushing storage only
 * when the session is idle. PGlite's `execProtocolRaw` syncs the data directory
 * after every call by default; on an IndexedDB-backed directory that walks every
 * file, so each statement of a `BEGIN … COMMIT` paid a flush that grows with the
 * table count. Here a call skips PGlite's own sync and the flush happens once,
 * before the reply is released, when the reply holds a commit (`commitsIn`: any
 * idle `ReadyForQuery`, or any `COMMIT` CommandComplete — a batched reply may
 * commit and then open a transaction, `COMMIT AND CHAIN`, or `Execute(COMMIT)`
 * with no `Sync`): a committed statement or transaction is durable before its
 * client hears of it. Replies that commit nothing flush nothing.
 *
 * Every PGlite call in the worker must go through the scheduler: PGlite's
 * `syncToFs()` returns without waiting when another sync is already scheduled,
 * so an outside caller would break "flushed before acknowledged".
 */
import type { Engine } from './engineScheduler.js';
import { commitsIn } from './pgMessages.js';
import type { PGliteLike } from './pgliteLoader.js';

export function durableEngine(instance: Pick<PGliteLike, 'execProtocolRaw' | 'syncToFs'>): Engine {
  return {
    async exec(messages) {
      const reply = await instance.execProtocolRaw(messages, { syncToFs: false });
      if (commitsIn(reply)) await instance.syncToFs();
      return reply;
    },
  };
}
