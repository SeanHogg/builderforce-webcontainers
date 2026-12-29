/**
 * A container's Worker: unpacks or builds its image, boots its virtual machine, runs its program and saves its volumes.
 * It has no network: the page answers what it asks for ({@link Question}), and relays its connections.
 */
import type { ResourceReport } from '@seanhogg/builderforce-webcontainers-core';
import { applyLayers, effectiveCommand, guestScript, imageEnv, resolveGuestUser, rootfsArchive, untar } from '@seanhogg/builderforce-webcontainers-core/containers';
import { messageOf, sleep } from '../app/asyncHelpers.js';
import { RelayedChannels } from '../node/relayedChannels.js';
import { execInGuest } from './guestExec.js';
import { connectNetwork, type GuestNetwork } from './guestNetwork.js';
import { memoryProblem, startProgram } from './guestProgram.js';
import type { GuestMessage } from './guestControl.js';
import { buildImage, type BuiltImage } from './imageBuilder.js';
import { Machine } from './machine.js';
import type { Answers, ContainerStart, FromContainer, Question, ToContainer } from './protocol.js';
import { unpackImage } from './unpackImage.js';

const SAVE_INTERVAL_MS = 10_000;
const PORT_CHECK_MS = 100;
/** A build's machine is not the container: its packages need room the finished service may not. */
const BUILD_MEMORY_MB = 512;
const DEFAULT_STOP_SIGNAL = 'SIGTERM';
const SIGNAL_NUMBERS: Readonly<Record<string, number>> = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGUSR1: 10, SIGUSR2: 12, SIGTERM: 15, SIGWINCH: 28 };

const post = (message: FromContainer, transfer: Transferable[] = []) => (self as unknown as { postMessage(message: unknown, transfer: Transferable[]): void }).postMessage(message, transfer);
const reportFailure = (error: unknown) => post({ type: 'failed', message: messageOf(error) });

/** `SIGTERM`, `TERM` or `15` as its number. */
const signalNumber = (signal: string): number | undefined => (/^\d+$/.test(signal) ? Number(signal) : SIGNAL_NUMBERS[signal.startsWith('SIG') ? signal : `SIG${signal}`]);

/** Questions to the page and their answers. */
const questions = {
  next: 1,
  waiting: new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>(),
  ask<K extends Question['kind']>(question: Extract<Question, { kind: K }>): Promise<Answers[K]> {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject });
      post({ type: 'ask', id, question });
    });
  },
  answer({ id, answer, error }: Extract<ToContainer, { type: 'answer' }>): void {
    const waiter = this.waiting.get(id);
    this.waiting.delete(id);
    if (error !== undefined) waiter?.reject(new Error(error));
    else waiter?.resolve(answer);
  },
};

const inbound = new RelayedChannels('inbound', (message) => post(message));
const outbound = new RelayedChannels('outbound', (message) => post(message));

/** Guest measurements as the runtime reports every service's: CPU time used, and memory against the limit. */
function usageReporter(machine: Machine, memoryMb: number): (message: Extract<GuestMessage, { kind: 'usage' }>) => void {
  let last: { busy: number; total: number; ms: number } | undefined;
  let cpuMs = 0;
  return ({ busyTicks: busy, totalTicks: total, availableKb }) => {
    const ms = machine.availableMs;
    if (last && total > last.total) cpuMs += (Math.max(0, busy - last.busy) / (total - last.total)) * (ms - last.ms);
    last = { busy, total, ms };
    const heapTotalBytes = memoryMb * 1024 * 1024;
    const report: ResourceReport = { cpuMs, memory: { available: true, heapUsedBytes: Math.max(0, heapTotalBytes - availableKb * 1024), heapTotalBytes } };
    post({ type: 'usage', report });
  };
}

class Container {
  private constructor(
    private readonly machine: Machine,
    private readonly network: GuestNetwork,
    private readonly start: ContainerStart,
    private readonly image: BuiltImage,
  ) {}

  static async create(start: ContainerStart): Promise<Container> {
    const { limits, boot } = start;
    const log = (text: string) => post({ type: 'output', text });
    const bootWith = (memoryMb: number) => Machine.boot({ boot, memoryMb, cpus: limits.cpus, onOutput: log });
    const image = async (): Promise<BuiltImage> => {
      const { source } = start;
      if (source.kind === 'image') return { rootfs: await unpackImage(source.image), settings: source.image.config.config ?? {} };
      if (source.kind === 'built') return { rootfs: applyLayers([untar(source.image.archive)]), settings: source.image.settings };
      const memoryMb = Math.max(limits.memoryMb, BUILD_MEMORY_MB);
      const built = await buildImage(source.build, { pull: (name) => questions.ask({ kind: 'pull', image: name }), boot: async () => withDownloads(await bootWith(memoryMb)), memoryMb, log });
      const archive = rootfsArchive(built.rootfs);
      post({ type: 'built', image: { settings: built.settings, archive } }, [archive.buffer]);
      return built;
    };
    const { rootfs, settings } = await image();
    const user = resolveGuestUser(rootfs, settings.User);
    if (!user.ok) throw new Error(user.reason);
    const script = guestScript({ argv: effectiveCommand(settings, start.command), env: { ...imageEnv(settings), ...start.env }, workingDir: settings.WorkingDir, user: user.user });
    const problem = memoryProblem(rootfs, limits.memoryMb);
    if (problem) throw new Error(problem);

    const machine = await bootWith(limits.memoryMb);
    const container = new Container(machine, networkOf(machine, new Set(start.outboundPorts)), start, { rootfs, settings });
    const report = usageReporter(machine, limits.memoryMb);
    machine.onMessage((message) => {
      if (message.kind === 'usage') report(message);
    });
    const exited = machine.next('exit');
    // error-logging: a guest that fails to start is reported by `startProgram` below.
    exited.catch(() => undefined);
    await startProgram(machine, { name: start.name, rootfs, script, hostNames: start.hostNames, mounts: start.mounts, volumes: start.volumes });
    post({ type: 'started' });
    container.run(exited).catch(reportFailure);
    return container;
  }

  private async run(exited: Promise<{ code: number }>): Promise<void> {
    let running = true;
    const stopped = exited.then(({ code }) => {
      running = false;
      return code;
    });
    void this.watchPort(() => running);
    // Saves run one at a time, and the last one after the program ended.
    while (running) {
      await Promise.race([stopped, sleep(SAVE_INTERVAL_MS)]);
      if (running) await this.saveVolumes();
    }
    const code = await stopped;
    post({ type: 'ended' });
    await this.saveVolumes();
    inbound.closeAll(true);
    outbound.closeAll(true);
    await this.machine.destroy();
    post({ type: 'exit', code });
  }

  private async watchPort(running: () => boolean): Promise<void> {
    const port = this.start.containerPort;
    if (port === undefined) return;
    while (running()) {
      if (await Promise.race([this.network.listens(port), sleep(PORT_CHECK_MS * 10).then(() => false)])) return post({ type: 'listening' });
      await sleep(PORT_CHECK_MS);
    }
  }

  private async saveVolumes(): Promise<void> {
    for (const name of Object.keys(this.start.mounts)) {
      const answer = this.machine.next(['saved', 'unchanged', 'save-failed'], (message) => message.name === name);
      this.machine.send(`save ${name}`);
      const { kind } = await answer;
      if (kind === 'save-failed') post({ type: 'output', text: `The volume "${name}" could not be saved.\n` });
      if (kind !== 'saved') continue;
      const archive = await this.machine.takeFile(`volume-${name}.tar`);
      post({ type: 'volume', name, archive }, [archive.buffer]);
    }
  }

  signal(signal: string): void {
    // A paused program could not hear it.
    void this.resume();
    const number = signalNumber(signal === DEFAULT_STOP_SIGNAL ? (this.image.settings.StopSignal ?? signal) : signal);
    if (number !== undefined) this.machine.send(`signal ${number}`);
  }

  async exec(id: number, argv: string[]): Promise<void> {
    try {
      const user = resolveGuestUser(this.image.rootfs, this.image.settings.User);
      if (!user.ok) throw new Error(user.reason);
      const script = guestScript({ argv, env: { ...imageEnv(this.image.settings), ...this.start.env }, workingDir: this.image.settings.WorkingDir, user: user.user });
      post({ type: 'exec-exit', id, result: await execInGuest(this.machine, script) });
    } catch (error) {
      post({ type: 'exec-exit', id, error: messageOf(error) });
    }
  }

  dial(connId: number): void {
    inbound.add(connId, this.network.dial(this.start.containerPort!));
  }

  pause = () => this.machine.pause();
  resume = () => this.machine.resume();
}

let nextOutbound = 1;

function networkOf(machine: Machine, outboundPorts: ReadonlySet<number>): GuestNetwork {
  return connectNetwork(machine.network, (listener) => machine.onConnection(listener), {
    outboundPorts,
    onOutbound(channel, port) {
      const connId = nextOutbound++;
      post({ type: 'outbound-open', connId, port });
      outbound.add(connId, channel);
    },
    download: (request) => questions.ask({ kind: 'egress', request }),
  });
}

/** A build's machine reaches the package mirrors and nothing else. */
function withDownloads(machine: Machine): Machine {
  networkOf(machine, new Set());
  return machine;
}

let container: Promise<Container> | undefined;

function receive(message: ToContainer): void {
  if (inbound.owns(message)) return inbound.receive(message);
  if (outbound.owns(message)) return outbound.receive(message);
  if (message.type === 'answer') return questions.answer(message);
  if (message.type === 'start') {
    container ??= Container.create(message);
    container.catch(reportFailure);
    return;
  }
  // A failure to start was reported above, so it is not reported once per message.
  void container?.then((running) => {
    if (message.type === 'signal') running.signal(message.signal);
    else if (message.type === 'exec') void running.exec(message.id, message.argv);
    else if (message.type === 'inbound-open') running.dial(message.connId);
    else if (message.type === 'pause' || message.type === 'resume') void running[message.type]();
  }, () => undefined);
}

self.onmessage = (event: MessageEvent) => receive(event.data as ToContainer);
