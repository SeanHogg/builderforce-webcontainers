/**
 * The host's own `queueMicrotask`, captured once at module load.
 *
 * A guest process replaces `globalThis.queueMicrotask` (on a dedicated worker, the real global) with
 * its loop's, which captures the sender's async-context frame and stops once the guest loop exits.
 * Host plumbing (byte-channel delivery and close, IPC and socket transport, process start, cleanup)
 * must do neither: it runs after the guest stopped and must not inherit whichever request scheduled
 * it. It schedules through here. A callback exposed to the guest goes through the guest's loop
 * (`loop.queueMicrotask` / `loop.nextTick`) so the frame it was registered in is the one it runs in.
 */
export const hostQueueMicrotask: (callback: () => void) => void = globalThis.queueMicrotask.bind(globalThis);
