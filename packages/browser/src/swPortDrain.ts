/**
 * Port draining for the service worker router: a port an attach REPLACES must keep
 * answering until the requests already in flight on it have settled.
 *
 * The page asks for a fresh attach whenever the worker does (a restart, a stale
 * nonce, a request that found no port yet), and that can happen just after the
 * first attach, while the first page request is still being served on its port.
 * Releasing the replaced port at once drops that request's answer, which then
 * times out as a 504. So a replaced port with requests in flight is only
 * retired: it stops being used for new requests, and is released when its last
 * request settles (answered, streamed to the end, cancelled, timed out) or the
 * preview detaches. A port with nothing in flight is released immediately.
 *
 * Security is untouched: only a port `acceptAttach` admitted is ever installed
 * or retired here, and a retired port is never handed a new request.
 */
export function createPortDrain<P extends object>(release: (port: P) => void) {
  /** Port → the request ids sent on it that have not settled. */
  const inflight = new Map<P, Set<number>>();
  /** Replaced ports waiting for their last request. */
  const retiring = new Map<P, string>();

  return {
    /** `reqId` was sent on `port`. */
    begin(port: P, reqId: number): void {
      const ids = inflight.get(port) ?? new Set<number>();
      ids.add(reqId);
      inflight.set(port, ids);
    },

    /** `reqId` on `port` is over; a retired port with nothing left is released. */
    settle(port: P, reqId: number): void {
      const ids = inflight.get(port);
      if (!ids) return;
      ids.delete(reqId);
      if (ids.size > 0) return;
      inflight.delete(port);
      if (retiring.delete(port)) release(port);
    },

    /** `port` of preview `id` was replaced: released now, or once its in-flight requests settle. */
    retire(port: P, id: string): void {
      if (inflight.has(port)) retiring.set(port, id);
      else release(port);
    },

    /** Whether `reqId` was sent on `port` and has not settled: only that port may answer it. */
    owns(port: P, reqId: number): boolean {
      return inflight.get(port)?.has(reqId) ?? false;
    },

    /** The requests sent on `port` that have not settled. */
    inflightOf(port: P): number[] {
      return [...(inflight.get(port) ?? [])];
    },

    /** `port` is released for good (timeout, detach): forget what was in flight on it. */
    forget(port: P): void {
      inflight.delete(port);
      retiring.delete(port);
    },

    /** The ports of preview `id` retired and still draining. */
    retired(id: string): P[] {
      return [...retiring].filter(([, owner]) => owner === id).map(([port]) => port);
    },
  };
}

export type PortDrain<P extends object> = ReturnType<typeof createPortDrain<P>>;
