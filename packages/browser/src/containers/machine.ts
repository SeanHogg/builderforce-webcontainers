/** One container's virtual machine: v86 booted from the Linux image, its files, its control line and its CPU share. */
import { V86 } from 'v86';
import { guestLineReader, type GuestMessage } from './guestControl.js';
import type { GuestAdapter, GuestConnection } from './guestNetwork.js';
import type { BootFiles } from './protocol.js';

/** `panic=-1` reboots at once, which v86 reports as a stopped CPU rather than a silent hang. */
const KERNEL_COMMAND_LINE = 'console=ttyS0 quiet panic=-1 mitigations=off nowatchdog random.trust_cpu=on';
const BOOT_TIMEOUT_MS = 90_000;
/** Ends the kernel's own console output; what follows is the program's. */
const OUTPUT_START = 0x1e;
const CPU_PERIOD_MS = 100;
const OUTPUT_FLUSH_MS = 20;
const BOOT_LOG_LINES = 12;

interface GuestFiles {
  SearchPath(path: string): { id: number; parentid: number };
  DeleteData(id: number): Promise<void>;
  Unlink(parentId: number, name: string): number;
}

/** What v86 has beyond its type declarations. */
type Emulator = V86 & {
  network_adapter: GuestAdapter;
  fs9p: GuestFiles;
  add_listener(event: 'tcp-connection', listener: (connection: GuestConnection) => void): void;
};

type MessageOf<K extends GuestMessage['kind']> = GuestMessage & { kind: K };

export interface MachineOptions {
  boot: BootFiles;
  memoryMb: number;
  /** Share of one core. */
  cpus: number;
  onOutput(text: string): void;
}

export class Machine {
  private readonly listeners = new Set<(message: GuestMessage) => void>();
  private readonly emulator: Emulator;
  private readonly decoder = new TextDecoder();
  private pendingOutput: number[] = [];
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private outputStarted = false;
  private paused = false;
  private destroyed = false;
  private readonly throttle: ReturnType<typeof setInterval> | undefined;
  /** Time the CPU was allowed to run, and since when it has been. */
  private ranMs = 0;
  private runningSince: number | undefined = performance.now();

  private constructor(private readonly options: MachineOptions) {
    const { boot, memoryMb, cpus } = options;
    const buffer = (bytes: Uint8Array) => ({ buffer: bytes });
    this.emulator = new V86({
      wasm_fn: async (imports) => (await WebAssembly.instantiate(boot['v86.wasm'] as Uint8Array<ArrayBuffer>, imports)).instance.exports,
      memory_size: memoryMb * 1024 * 1024,
      vga_memory_size: 1024 * 1024,
      bios: buffer(boot['seabios.bin']),
      vga_bios: buffer(boot['vgabios.bin']),
      bzimage: buffer(boot.vmlinuz),
      initrd: buffer(boot['initramfs.gz']),
      cmdline: KERNEL_COMMAND_LINE,
      filesystem: {},
      net_device: { type: 'virtio', relay_url: 'fetch' },
      uart1: true,
      autostart: true,
      disable_keyboard: true,
      disable_mouse: true,
      disable_speaker: true,
    }) as Emulator;
    this.emulator.add_listener('serial0-output-byte', (byte) => this.output(byte));
    this.emulator.add_listener('serial1-output-byte', guestLineReader((message) => {
      for (const listener of [...this.listeners]) listener(message);
    }));
    if (cpus < 1) this.throttle = setInterval(() => this.runFor(CPU_PERIOD_MS * cpus), CPU_PERIOD_MS);
  }

  /** Boot, and wait for the guest to take commands. */
  static async boot(options: MachineOptions): Promise<Machine> {
    const machine = new Machine(options);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`The container's Linux system did not start within ${BOOT_TIMEOUT_MS / 1000} s.\n${machine.bootLog()}`)), BOOT_TIMEOUT_MS);
    });
    try {
      await Promise.race([machine.next('ready'), late]);
      return machine;
    } catch (error) {
      await machine.destroy();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  get network(): GuestAdapter {
    return this.emulator.network_adapter;
  }

  onConnection(listener: (connection: GuestConnection) => void): void {
    this.emulator.add_listener('tcp-connection', listener);
  }

  onMessage(listener: (message: GuestMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The next message of one of `kinds` that `matches`; rejects when the guest says it failed. */
  next<K extends GuestMessage['kind']>(kinds: K | readonly K[], matches: (message: MessageOf<K>) => boolean = () => true): Promise<MessageOf<K>> {
    const wanted: readonly string[] = typeof kinds === 'string' ? [kinds] : kinds;
    return new Promise((resolve, reject) => {
      const stop = this.onMessage((message) => {
        if (message.kind === 'failed') {
          stop();
          reject(new Error(`The container could not start: ${message.reason}.`));
        } else if (wanted.includes(message.kind) && matches(message as MessageOf<K>)) {
          stop();
          resolve(message as MessageOf<K>);
        }
      });
    });
  }

  send(command: string): void {
    this.emulator.serial_send_bytes(1, new TextEncoder().encode(`${command}\n`));
  }

  writeFile(name: string, content: string | Uint8Array): Promise<void> {
    return this.emulator.create_file(name, typeof content === 'string' ? new TextEncoder().encode(content) : content);
  }

  /** Read a file the guest wrote to the share, and free it there. */
  async takeFile(name: string): Promise<Uint8Array> {
    const content = (await this.emulator.read_file(name)).slice();
    const files = this.emulator.fs9p;
    const { id, parentid } = files.SearchPath(name);
    await files.DeleteData(id);
    // v86's own `DeleteNode` looks a top-level file up by the wrong name.
    files.Unlink(parentid, name);
    return content;
  }

  /** Milliseconds the CPU has been allowed to run: a pause and the CPU limit do not count. */
  get availableMs(): number {
    return this.ranMs + (this.runningSince === undefined ? 0 : performance.now() - this.runningSince);
  }

  async pause(): Promise<void> {
    this.paused = true;
    await this.halt();
  }

  async resume(): Promise<void> {
    this.paused = false;
    await this.run();
  }

  async destroy(): Promise<void> {
    this.destroyed = true;
    clearInterval(this.throttle);
    this.flushOutput();
    await this.emulator.destroy();
  }

  private async run(): Promise<void> {
    if (this.paused || this.destroyed) return;
    this.runningSince ??= performance.now();
    await this.emulator.run();
  }

  private async halt(): Promise<void> {
    this.ranMs = this.availableMs;
    this.runningSince = undefined;
    await this.emulator.stop();
  }

  /** One period of a limited CPU: run for `ms`, then wait for the next. */
  private runFor(ms: number): void {
    if (this.paused || this.destroyed) return;
    void this.run();
    setTimeout(() => {
      if (!this.destroyed) void this.halt();
    }, ms);
  }

  private output(byte: number): void {
    if (!this.outputStarted && byte === OUTPUT_START) {
      this.outputStarted = true;
      this.pendingOutput = [];
      return;
    }
    this.pendingOutput.push(byte);
    if (this.outputStarted) this.flushTimer ??= setTimeout(() => this.flushOutput(), OUTPUT_FLUSH_MS);
  }

  flushOutput(): void {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    if (!this.outputStarted || this.pendingOutput.length === 0) return;
    const text = this.decoder.decode(Uint8Array.from(this.pendingOutput), { stream: true });
    this.pendingOutput = [];
    if (text) this.options.onOutput(text);
  }

  /** The kernel's last lines, for a boot that failed. */
  private bootLog(): string {
    return new TextDecoder().decode(Uint8Array.from(this.pendingOutput)).split('\n').slice(-BOOT_LOG_LINES).join('\n');
  }
}
