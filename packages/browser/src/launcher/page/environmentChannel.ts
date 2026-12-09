/**
 * The page half of the environment channel (`../environmentProtocol.ts`): frames out, commands in.
 *  - {@link createFrameSender}: the projected environment plus a log tail, posted to the host at most once per
 *    interval however often the runtime changes (coalesced), each frame with a rising `seq`;
 *  - {@link createCommandExecutor}: runs a host command on the runtime, flushes the resulting frame and only then acks,
 *    so a host that awaits a command reads the new state;
 *  - {@link openEnvironmentChannel}: opened as early as the page can (before the runtime boots): it follows the
 *    host's command stream, reconnecting with backoff, queues commands that arrive before the runtime exists and
 *    runs them once `attach` gives it the runtime. Failures are reported once, never swallowed.
 */
import { messageOf } from '../../app/asyncHelpers.js';
import type { ApplicationRuntime } from '../../app/types.js';
import type { EnvironmentCommand, EnvironmentLogLine, EnvironmentPost } from '../environmentProtocol.js';
import type { LaunchClient } from './launchConfig.js';
import { projectLauncherEnvironment } from './environmentProjection.js';
import type { PlannedService } from './launchProgress.js';

/** The log lines a frame carries. */
export const FRAME_LOG_TAIL = 200;
export const FRAME_INTERVAL_MS = 250;
export const RECONNECT_MIN_MS = 500;
export const RECONNECT_MAX_MS = 15_000;

type Frame = Extract<EnvironmentPost, { kind: 'frame' }>;

export interface FrameSenderOptions {
  post: (post: EnvironmentPost) => Promise<void> | void;
  build: () => Frame;
  /** Hears a failed build or post: the FIRST failure only, until a post succeeds again. */
  onError?: (error: unknown) => void;
  intervalMs?: number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export function createFrameSender(options: FrameSenderOptions) {
  const intervalMs = options.intervalMs ?? FRAME_INTERVAL_MS;
  const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
  const clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  let timer: unknown;
  let stopped = false;
  let failing = false;

  function fail(error: unknown): void {
    if (failing) return;
    failing = true;
    options.onError?.(error);
  }

  /** Send a frame now; resolves when it was posted (or failed: reported, never thrown). */
  function flush(): Promise<void> {
    if (timer !== undefined) clearTimer(timer);
    timer = undefined;
    if (stopped) return Promise.resolve();
    try {
      return Promise.resolve(options.post(options.build())).then(
        () => void (failing = false),
        (error: unknown) => fail(error),
      );
    } catch (error) {
      fail(error);
      return Promise.resolve();
    }
  }

  return {
    /** Ask for a frame: any number of calls within the interval send ONE, built when it is sent. */
    schedule(): void {
      if (stopped || timer !== undefined) return;
      timer = setTimer(() => void flush(), intervalMs);
    },
    flush,
    stop(): void {
      stopped = true;
      if (timer !== undefined) clearTimer(timer);
      timer = undefined;
    },
  };
}

export type CommandTarget = Pick<ApplicationRuntime, 'restart' | 'stopService' | 'startService' | 'stop'>;

export interface CommandExecutorOptions {
  ack: (post: EnvironmentPost) => Promise<void> | void;
  /** Sends the frame for the state the command left; awaited BEFORE the ack. */
  flush: () => Promise<void>;
  pageId: string;
  /** Hears an ack that could not be posted. */
  onError?: (error: unknown) => void;
}

/** Runs `command` on `target`, flushes the frame, then acks it: `ok`, or `ok: false` with the error's message. Never throws. */
export function createCommandExecutor(target: CommandTarget, options: CommandExecutorOptions) {
  return async function execute(command: EnvironmentCommand): Promise<void> {
    let reason: string | undefined;
    try {
      if (command.kind === 'stopAll') await target.stop();
      else await target[command.kind](command.serviceId);
    } catch (error) {
      reason = messageOf(error);
    }
    await options.flush();
    try {
      await options.ack({ kind: 'ack', pageId: options.pageId, id: command.id, ok: reason === undefined, ...(reason !== undefined ? { reason } : {}) });
    } catch (error) {
      options.onError?.(error);
    }
  };
}

/** What `attach` needs once the application exists. */
export interface EnvironmentAttachment {
  application: ApplicationRuntime;
  planned: readonly PlannedService[];
  name: string | null;
  environment: string | null;
  /** The page's log lines, read when a frame is built. */
  logs: () => readonly EnvironmentLogLine[];
}

export interface EnvironmentChannelOptions {
  client: Pick<LaunchClient, 'postEnvironment' | 'followCommands'>;
  /** Report a failure (the page's `client.report({ kind: 'error' })`). */
  report: (message: string) => void;
  signal: AbortSignal;
  /** This page load's instance id (default: a fresh random one). */
  pageId?: string;
  /** Test seams. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  frames?: Pick<FrameSenderOptions, 'intervalMs' | 'setTimer' | 'clearTimer'>;
}

const sleepFor = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });

/** A reporter that says the first failure and then stays quiet until `recovered()`. */
function reportOnce(report: (message: string) => void, what: string) {
  let reported = false;
  return {
    failed(error: unknown): void {
      if (reported) return;
      reported = true;
      report(`${what}: ${messageOf(error)}`);
    },
    recovered: () => void (reported = false),
  };
}

/** Open the command stream now; `attach` once the runtime exists, `notify()` after any runtime or log change. */
export function openEnvironmentChannel(options: EnvironmentChannelOptions): { attach(attachment: EnvironmentAttachment): void; notify(): void } {
  const pageId = options.pageId ?? crypto.randomUUID();
  const sleep = options.sleep ?? sleepFor;
  const postFailure = reportOnce(options.report, 'The environment frame could not be sent');
  const streamFailure = reportOnce(options.report, 'The environment command stream failed');
  const unreadable = reportOnce(options.report, 'The host sent a command the page cannot read');
  let seq = 0;
  let sender: ReturnType<typeof createFrameSender> | undefined;
  let execute: ((command: EnvironmentCommand) => Promise<void>) | undefined;
  /** Commands that arrived before the runtime existed; they run on `attach`. */
  const waiting: EnvironmentCommand[] = [];

  const onCommand = (command: EnvironmentCommand) => {
    if (execute) void execute(command);
    else waiting.push(command);
  };

  async function follow(): Promise<void> {
    let delay = RECONNECT_MIN_MS;
    while (!options.signal.aborted) {
      try {
        await options.client.followCommands(pageId, onCommand, options.signal, {
          onOpen: () => {
            delay = RECONNECT_MIN_MS;
            streamFailure.recovered();
            sender?.schedule(); // the host may have dropped this page's view when the stream broke
          },
          onUnreadable: (data) => unreadable.failed(data.slice(0, 200)),
        });
      } catch (error) {
        if (options.signal.aborted) return;
        streamFailure.failed(error);
      }
      if (options.signal.aborted) return;
      await sleep(delay, options.signal);
      delay = Math.min(delay * 2, RECONNECT_MAX_MS);
    }
  }
  void follow();

  return {
    attach(attachment) {
      const frames = createFrameSender({
        post: options.client.postEnvironment,
        onError: postFailure.failed,
        ...options.frames,
        build: () => ({
          kind: 'frame',
          pageId,
          seq: ++seq,
          view: projectLauncherEnvironment({ planned: attachment.planned, services: attachment.application.listServices(), name: attachment.name, environment: attachment.environment }),
          logs: attachment.logs().slice(-FRAME_LOG_TAIL).map(({ serviceId, source, text, at }) => ({ serviceId, source, text, ...(at !== undefined ? { at } : {}) })),
        }),
      });
      sender = frames;
      options.signal.addEventListener('abort', () => frames.stop(), { once: true });
      execute = createCommandExecutor(attachment.application, { ack: options.client.postEnvironment, flush: frames.flush, pageId, onError: postFailure.failed });
      frames.schedule();
      for (const command of waiting.splice(0)) void execute(command);
    },
    notify: () => sender?.schedule(),
  };
}
