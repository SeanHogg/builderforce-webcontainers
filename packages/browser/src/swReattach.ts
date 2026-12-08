/**
 * Waiting for a preview's page to re-attach, apart from the router (`swRouter`): the worker was restarted and lost its ports, so
 * a request for an unknown id asks the open pages to attach again and waits.
 *
 * A subresource waits `waitMs` and asks once. A top-level NAVIGATION waits `navigationWaitMs` (opening a tab backgrounds the
 * preview's own tab, which then reconnects slowly) and asks again every `waitMs`, but only while no attach has started since the
 * last ask: every ask makes the page build a new port, so asking again while it is attaching would only replace a port a
 * moment after the first request went out on it.
 *
 * Also what a navigation that found no port answers: a readable page that says why.
 */
import { notRunningPage, type NotRunningReason } from './swNotRunningPage.js';
import type { PreviewTarget, RoutedResponse } from './swRouter.js';

/** What a wait learned, for the answer when no port came. */
export interface ReattachProbe {
  /** The most pages any ask reached; undefined when `requestReattach` does not say. */
  pagesAsked?: number;
}

export interface ReattachWaiterOptions<P> {
  /** Ask open pages to re-attach `id`; may return how many it asked. */
  requestReattach(id: string): Promise<number | void> | number | void;
  /** How long a subresource waits, and the interval between a navigation's re-asks. */
  waitMs: number;
  /** How long a navigation waits. */
  navigationWaitMs: number;
  now(): number;
  /** An attach for `id` is being judged right now: it answers the wait, so no ask is made. */
  attachInFlight(id: string): boolean;
  /** A failed ask (never thrown out of a navigation's wait). */
  onError(id: string, error: unknown): void;
}

export function createReattachWaiter<P>(options: ReattachWaiterOptions<P>) {
  const waiters = new Map<string, Array<(port: P | undefined) => void>>();
  /** Counts every attach that started, so a re-ask can tell whether one began since the last ask. */
  let attachSeq = 0;

  return {
    /** An attach (any id) has started. */
    noteAttach(): void {
      attachSeq++;
    },
    /** Whether a request waits for `id`. */
    waiting: (id: string): boolean => waiters.has(id),
    /** `port` arrived for `id`: every wait on it ends. */
    wake(id: string, port: P): void {
      const list = waiters.get(id) ?? [];
      waiters.delete(id);
      for (const resolve of list) resolve(port);
    },
    /** Ask the pages to re-attach `id` and wait for its port (undefined: none came in time). */
    async wait(id: string, navigation: boolean, probe?: ReattachProbe): Promise<P | undefined> {
      let lastAskAt = options.now();
      let seqAtAsk = attachSeq;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let retry: ReturnType<typeof setInterval> | undefined;
      let finish: (port: P | undefined) => void = () => {};
      const arrived = new Promise<P | undefined>((resolve) => {
        finish = (port) => {
          clearTimeout(timer);
          clearInterval(retry);
          resolve(port);
        };
      });
      const resolver = (port: P | undefined) => finish(port);
      const list = waiters.get(id) ?? [];
      list.push(resolver);
      waiters.set(id, list);
      /** Take this wait out of the table (a timeout, or a failed ask): the key goes with its last waiter. */
      const drop = () => {
        const rest = (waiters.get(id) ?? []).filter((wake) => wake !== resolver);
        if (rest.length > 0) waiters.set(id, rest);
        else waiters.delete(id);
      };
      timer = setTimeout(() => {
        drop();
        finish(undefined);
      }, navigation ? options.navigationWaitMs : options.waitMs);

      const ask = async () => {
        lastAskAt = options.now();
        seqAtAsk = attachSeq;
        const asked = await options.requestReattach(id);
        if (probe && typeof asked === 'number') probe.pagesAsked = Math.max(probe.pagesAsked ?? 0, asked);
      };
      if (navigation) {
        retry = setInterval(() => {
          if (options.attachInFlight(id) || attachSeq !== seqAtAsk || options.now() - lastAskAt < options.waitMs) return;
          ask().catch((error) => options.onError(id, error));
        }, options.waitMs);
      }
      if (!options.attachInFlight(id)) {
        try {
          await ask();
        } catch (error) {
          if (!navigation) {
            drop();
            finish(undefined); // nothing is waiting any more: stop the timers
            throw error;
          }
          options.onError(id, error); // a navigation still gets its page, never a rejection
        }
      }
      return arrived;
    },
  };
}

/** The response a navigation gets when no port came: a page saying why (no tab open, or it did not reconnect), never plain text. */
export function notRunningResponse(prefix: string, target: PreviewTarget, probe: ReattachProbe): RoutedResponse {
  const reason: NotRunningReason = probe.pagesAsked === 0 ? 'no-tab' : 'timeout';
  const body = notRunningPage({ reason, retryPath: `${prefix}${target.id}${target.path}${target.search}` });
  return { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }, body };
}
