/** The page's end of one container's Worker: its output, its connections, its saves and its exit. */
import { createChannelPair, type ByteChannel } from '@seanhogg/builderforce-webcontainers-core';
import type { ServiceResources } from '@seanhogg/builderforce-webcontainers-core';
import { deferred, messageOf, within, type Deferred } from '../app/asyncHelpers.js';
import type { WorkerLike } from '../node/processHost.js';
import { engineResources, receiveUsage, type StampedReport } from '../node/processUsage.js';
import { RelayedChannels } from '../node/relayedChannels.js';
import type { ImageSource } from './imageSource.js';
import type { Answers, BuiltImageFiles, ContainerStart, ExecResult, FromContainer, Question, ToContainer } from './protocol.js';

const KILLED = 137;
const FAILED = 1;
/** How long a killed container whose program already ended may still take to save its volumes. */
const LAST_SAVE_MS = 15_000;

export interface ContainerSessionOptions {
  worker: WorkerLike;
  start: ContainerStart;
  images: ImageSource;
  /** Open a connection as the container's service; undefined when it may not or nothing listens. */
  connect(port: number): ByteChannel | undefined;
  saveVolume(name: string, archive: Uint8Array): Promise<void>;
  saveBuild(image: BuiltImageFiles): Promise<void>;
}

export interface ContainerSession {
  readonly output: ReadableStream<string>;
  readonly started: Promise<void>;
  readonly listening: Promise<void>;
  /** Rejects when the container could not run at all; the exit code is then 1. */
  readonly failure: Promise<never>;
  /** Resolves once the program ended and every volume it sent is stored. */
  readonly exit: Promise<number>;
  resources(): ServiceResources;
  dial(): ByteChannel;
  signal(signal: string): void;
  pause(): void;
  resume(): void;
  exec(argv: string[]): Promise<ExecResult>;
}

export function openContainer({ worker, start, images, connect, saveVolume, saveBuild }: ContainerSessionOptions): ContainerSession {
  const post = (message: ToContainer, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
  const started = deferred<void>();
  const listening = deferred<void>();
  const failure = deferred<never>();
  // error-logging: a container can fail before anyone asks for its readiness; `finish` writes the reason to the output.
  failure.promise.catch(() => undefined);
  const exit = deferred<number>();
  const inbound = new RelayedChannels('inbound', (message) => post(message));
  const outbound = new RelayedChannels('outbound', (message) => post(message));
  const execs = new Map<number, Deferred<ExecResult>>();
  let nextId = 1;
  let usage: StampedReport | undefined;
  let saves: Promise<void> = Promise.resolve();
  let ended = false;
  let finished = false;
  let log!: ReadableStreamDefaultController<string>;
  const output = new ReadableStream<string>({ start: (controller) => void (log = controller) });

  const write = (text: string) => {
    if (!finished) log.enqueue(text);
  };
  /** Saves are stored in the order they arrive; one that fails is said, and the container goes on. */
  const save = (what: string, store: () => Promise<void>) => {
    saves = saves.then(store).catch((error: unknown) => write(`${what} could not be saved: ${messageOf(error)}\n`));
  };
  const finish = (code: number, reason?: string) => {
    if (finished) return;
    if (reason) write(`${reason}\n`);
    finished = true;
    worker.terminate();
    inbound.closeAll();
    outbound.closeAll();
    failure.reject(new Error(reason ?? `Exited with code ${code}.`));
    for (const waiting of execs.values()) waiting.reject(new Error('The container stopped.'));
    log.close();
    exit.resolve(code);
  };
  const answer = async (id: number, question: Question) => {
    try {
      const value: Answers[Question['kind']] = question.kind === 'pull' ? await images.pull(question.image) : await images.egress(question.request);
      if (!finished) post({ type: 'answer', id, answer: value });
    } catch (error) {
      if (!finished) post({ type: 'answer', id, error: messageOf(error) });
    }
  };

  const receive = (message: FromContainer): void => {
    if (inbound.owns(message)) return inbound.receive(message);
    if (outbound.owns(message)) return outbound.receive(message);
    switch (message.type) {
      case 'started':
        return started.resolve();
      case 'listening':
        return listening.resolve();
      case 'output':
        return write(message.text);
      case 'usage':
        usage = receiveUsage(usage, message.report);
        return;
      case 'volume':
        return save(`The volume "${message.name}"`, () => saveVolume(message.name, message.archive));
      case 'built':
        return save('The built image', () => saveBuild(message.image));
      case 'ended':
        ended = true;
        return;
      case 'exit':
        void saves.then(() => finish(message.code));
        return;
      case 'exec-exit': {
        const waiting = execs.get(message.id);
        execs.delete(message.id);
        if (message.result) waiting?.resolve(message.result);
        else waiting?.reject(new Error(message.error ?? 'The command could not run.'));
        return;
      }
      case 'outbound-open': {
        const channel = connect(message.port);
        if (channel) outbound.add(message.connId, channel);
        else post({ type: 'outbound-close', connId: message.connId });
        return;
      }
      case 'ask':
        return void answer(message.id, message.question);
      case 'failed':
        return finish(FAILED, message.message);
    }
  };
  worker.onmessage = (event) => {
    if (!finished) receive(event.data as FromContainer);
  };
  worker.onerror = (event) => finish(FAILED, event.message ?? 'The container stopped unexpectedly.');
  post(start, start.source.kind === 'image' ? start.source.image.layers.map(({ bytes }) => bytes.buffer) : []);

  return {
    output,
    started: started.promise,
    listening: listening.promise,
    failure: failure.promise,
    exit: exit.promise,
    resources: () => engineResources(usage),
    dial() {
      const [near, far] = createChannelPair();
      const connId = nextId++;
      post({ type: 'inbound-open', connId });
      inbound.add(connId, far);
      return near;
    },
    signal(signal) {
      if (finished) return;
      if (signal !== 'SIGKILL') return post({ type: 'signal', signal });
      if (!ended) return finish(KILLED);
      void within(exit.promise, { ms: LAST_SAVE_MS, onTimeout: () => finish(KILLED, 'The volumes were not saved in time.') });
    },
    pause: () => post({ type: 'pause' }),
    resume: () => post({ type: 'resume' }),
    exec(argv) {
      if (finished) return Promise.reject(new Error('The container is not running.'));
      const id = nextId++;
      const waiting = deferred<ExecResult>();
      execs.set(id, waiting);
      post({ type: 'exec', id, argv });
      return waiting.promise;
    },
  };
}
