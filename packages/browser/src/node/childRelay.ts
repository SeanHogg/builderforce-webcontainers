/**
 * The page side of the children ONE process Worker spawns (a shell running
 * `node`, `child_process.fork`, a `worker_threads` Worker): each is started as a
 * process of its own, and its output, exit and message channel are relayed back
 * to the spawning Worker, keyed by the Worker's own child id.
 *
 * Children are sibling Workers, so terminating the spawner's Worker does not
 * stop them: whoever ends the spawner calls `killAll` (a child's own end does
 * the same for ITS children, so the whole tree goes).
 *
 * A child's identity is never decided here: the spawn callback starts it as its
 * parent's (processIdentity.ts), whatever the Worker's message says. A
 * `detached` child outlives its parent but not its application: it stays
 * attributed, and `ProcessHost.killApplication` ends it.
 */
import { runSyncSpawn, type AtomicsLike, type ChildHandle, type ProcessOptions } from '@seanhogg/builderforce-webcontainers-core';
import type { HostToWorker, WorkerToHost } from './protocol.js';

type ChildMessage = Extract<WorkerToHost, { type: 'spawn' | 'spawn-sync' | 'child-stdin' | 'child-kill' | 'child-resize' | 'child-ipc' | 'child-ipc-disconnect' }>;

const CHILD_MESSAGES = new Set<string>(['spawn', 'spawn-sync', 'child-stdin', 'child-kill', 'child-resize', 'child-ipc', 'child-ipc-disconnect']);

export function isChildMessage(message: WorkerToHost): message is ChildMessage {
  return CHILD_MESSAGES.has(message.type);
}

export class ChildRelay {
  private readonly children = new Map<number, { handle: ChildHandle; detached: boolean }>();
  private syncCount = 0;

  constructor(
    private readonly spawn: (command: string, args: string[], options: ProcessOptions) => ChildHandle,
    private readonly post: (message: HostToWorker) => void,
    private readonly atomics: AtomicsLike = Atomics,
  ) {}

  receive(message: ChildMessage): void {
    if (message.type === 'spawn') return this.start(message);
    if (message.type === 'spawn-sync') return this.startSync(message);
    const child = this.children.get(message.childId)?.handle;
    switch (message.type) {
      case 'child-stdin':
        if (message.data === null) child?.closeStdin();
        else child?.write(message.data);
        return;
      case 'child-kill':
        return child?.kill(message.signal);
      case 'child-resize':
        return child?.resize?.(message.cols, message.rows);
      case 'child-ipc':
        return child?.ipc?.send(message.data);
      case 'child-ipc-disconnect':
        return child?.ipc?.disconnect();
    }
  }

  /**
   * Signal every child still running, except `detached` ones (they outlive their
   * parent). Each child's own exit kills its children in turn, so this reaches
   * grandchildren too; SIGTERM falls back to terminating after the grace period.
   */
  killAll(signal: string): void {
    for (const { handle, detached } of this.children.values()) if (!detached) handle.kill(signal);
  }

  /**
   * A blocked Worker's `execSync`: the same asynchronous spawn, wrapped by core's
   * `runSyncSpawn`, which completes the Worker's shared slot. The child is tracked
   * (under a negative id) so ending the spawner still kills it.
   */
  private startSync(message: Extract<ChildMessage, { type: 'spawn-sync' }>): void {
    const id = -(++this.syncCount);
    const spawn = (command: string, args: string[], options: ProcessOptions) => {
      const handle = this.spawn(command, args, options);
      this.children.set(id, { handle, detached: false });
      void handle.exit.then(() => this.children.delete(id));
      return handle;
    };
    runSyncSpawn({ spawn, atomics: this.atomics }, message.request, message.slot);
  }

  private start(message: Extract<ChildMessage, { type: 'spawn' }>): void {
    const { childId } = message;
    let child: ChildHandle;
    try {
      child = this.spawn(message.command, message.args, { cwd: message.cwd, env: message.env, terminal: message.terminal, ipc: message.ipc, thread: message.thread });
    } catch (error) {
      return this.post({ type: 'child-error', childId, code: (error as { code?: string }).code ?? 'EFAIL', message: (error as Error).message });
    }
    this.children.set(childId, { handle: child, detached: !!message.detached });
    child.onStdout((data) => this.post({ type: 'child-out', childId, stream: 'stdout', data }));
    child.onStderr((data) => this.post({ type: 'child-out', childId, stream: 'stderr', data }));
    child.ipc?.onMessage((data) => this.post({ type: 'child-ipc', childId, data }));
    child.ipc?.onDisconnect(() => this.post({ type: 'child-ipc-disconnect', childId }));
    void child.exit.then((code) => {
      this.children.delete(childId);
      this.post({ type: 'child-exit', childId, code });
    });
  }
}
