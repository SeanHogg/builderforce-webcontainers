/**
 * The builtin module table for one runtime. Modules are built lazily on first
 * `require` (most programs touch a handful) and are per-process, because `fs`,
 * `path` and `process` close over that process's cwd, IO and event loop.
 */
import type { VirtualFileSystem } from '../vfs.js';
import type { ProgramIO, StdioChunk, System, ThreadInfo } from '../system/types.js';
import type { IpcEndpoint } from '../system/ipc.js';
import type { EventLoop } from './loop.js';
import type { NodeProcess } from './process.js';
import { createEventsModule } from './events.js';
import { createBufferModule } from './buffer.js';
import { createPathModule } from './path.js';
import { createUtilModule, types as utilTypes } from './util.js';
import { createStreamModule } from './stream/index.js';
import { createFsModule } from './fs/index.js';
import { createStdinRead } from './fs/stdinFd.js';
import { constants as fsConstants } from './fs/stats.js';
import { createCryptoModule } from './crypto.js';
import { createQuerystringModule, createUrlModule } from './urlqs.js';
import { createWasiModule } from './wasi/index.js';
import { createAssertModule } from './assert.js';
import { createZlibModule } from './zlib.js';
import { createHttpModule, createFetch } from './http/index.js';
import { createWebSocketClass } from './http/webSocketGlobal.js';
import { createNetModule } from './net/index.js';
import { createChildProcessModule } from './childProcess.js';
import { createWorkerThreadsModule } from './workerThreads.js';
import { createReadlineModule } from './readline.js';
import { createAsyncHooksModule } from './asyncHooks.js';
import type { AsyncContext } from './asyncContext.js';
import { createDiagnosticsChannelModule, createOsModule, createStringDecoderModule, createStubModules, createTimersModule, createTtyModule, createVmModule } from './misc.js';


export interface BuiltinDeps {
  fs: VirtualFileSystem;
  process: NodeProcess;
  loop: EventLoop;
  /** This process's async-context frame manager (`async_hooks` reads and writes it). */
  context: AsyncContext;
  system: System;
  io: ProgramIO;
  console: Console;
  /** Set when this process is a worker thread (`worker_threads.isMainThread` false). */
  thread?: ThreadInfo;
  /** The process's channel to its parent: a worker thread's `parentPort`. */
  ipc?: IpcEndpoint;
}

type Factory = (get: (name: string) => any) => unknown;

export function createBuiltins(deps: BuiltinDeps) {
  const { process: proc, loop, system } = deps;
  const env = () => proc.env as Record<string, string | undefined>;
  const stubs = createStubModules();
  const clientDeps = { system, loop };
  /** What starting other processes needs: child_process and worker_threads alike. */
  const spawnDeps = {
    system,
    loop,
    cwd: () => proc.cwd() as string,
    env,
    stdout: (c: StdioChunk) => void proc.stdout.write(c),
    stderr: (c: StdioChunk) => void proc.stderr.write(c),
  };

  const factories: Record<string, Factory> = {
    assert: () => createAssertModule(false),
    'assert/strict': () => createAssertModule(true),
    async_hooks: () => createAsyncHooksModule(deps.context),
    buffer: () => createBufferModule(),
    child_process: () => createChildProcessModule(spawnDeps),
    worker_threads: () => createWorkerThreadsModule({ ...spawnDeps, thread: deps.thread, ipc: deps.ipc }),
    console: () => Object.assign(Object.create(deps.console), { Console: function Console() { return deps.console; } }),
    constants: (get) => ({ ...fsConstants, ...(get('os').constants.signals as object) }),
    crypto: () => createCryptoModule(),
    diagnostics_channel: () => createDiagnosticsChannelModule(),
    'dns/promises': (get) => get('dns').promises,
    events: () => createEventsModule(),
    fs: () => createFsModule({ vfs: deps.fs, cwd: () => proc.cwd(), stdout: deps.io.stdout, stderr: deps.io.stderr, hold: () => loop.hold(), readStdin: createStdinRead(deps.io, () => loop.hold()) }),
    'fs/promises': (get) => get('fs').promises,
    http: () => createHttpModule(clientDeps, 'http:'),
    https: () => createHttpModule(clientDeps, 'https:'),
    net: () => createNetModule(clientDeps),
    os: () => createOsModule(env),
    path: () => createPathModule(() => proc.cwd()),
    'path/posix': (get) => get('path'),
    'path/win32': (get) => get('path'),
    process: () => proc,
    querystring: () => createQuerystringModule(),
    readline: () => createReadlineModule(),
    'readline/promises': (get) => get('readline').promises,
    stream: () => createStreamModule(),
    'stream/promises': (get) => get('stream').promises,
    'stream/web': () => webStreamsModule(),
    'stream/consumers': () => ({
      text: async (stream: AsyncIterable<unknown>) => {
        let out = '';
        for await (const chunk of stream) out += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk as Uint8Array);
        return out;
      },
      json: async (stream: AsyncIterable<unknown>) => {
        let out = '';
        for await (const chunk of stream) out += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk as Uint8Array);
        return JSON.parse(out);
      },
    }),
    string_decoder: () => createStringDecoderModule(),
    sys: (get) => get('util'),
    timers: () => createTimersModule(loop),
    'timers/promises': (get) => get('timers').promises,
    tty: () => createTtyModule(!!deps.io.terminal),
    url: (get) => createUrlModule(get('querystring'), (path) => get('path').resolve(path)),
    util: () => createUtilModule(env, (message) => proc.stderr.write(message + '\n'), () => (proc.argv as string[]).slice(2), (line) => void proc.stdout.write(line)),
    'util/types': () => utilTypes,
    vm: () => createVmModule(),
    wasi: (get) => createWasiModule({ fs: get('fs'), stdout: (bytes) => void proc.stdout.write(bytes), stderr: (bytes) => void proc.stderr.write(bytes), exit: (code) => proc.exit(code) }),
    zlib: () => createZlibModule(),
  };
  for (const [name, mod] of Object.entries(stubs)) factories[name] ??= () => mod;

  const cache = new Map<string, unknown>();
  const get = (name: string): any => {
    if (cache.has(name)) return cache.get(name);
    const factory = factories[name];
    if (!factory) throw Object.assign(new Error(`No such built-in module: ${name}`), { code: 'ERR_UNKNOWN_BUILTIN_MODULE' });
    const mod = factory(get);
    cache.set(name, mod);
    return mod;
  };

  return {
    names: [...Object.keys(factories), 'module'].sort(),
    isBuiltin: (name: string) => name === 'module' || name in factories,
    get,
    fetch: createFetch(clientDeps),
    WebSocket: createWebSocketClass(clientDeps),
  };
}

export type Builtins = ReturnType<typeof createBuiltins>;

/** Every class Node 20's `stream/web` exports, taken from the platform (which has them all): readers, writers and controllers included. */
export const WEB_STREAM_NAMES = [
  'ReadableStream', 'ReadableStreamDefaultReader', 'ReadableStreamBYOBReader', 'ReadableStreamBYOBRequest', 'ReadableByteStreamController',
  'ReadableStreamDefaultController', 'TransformStream', 'TransformStreamDefaultController', 'WritableStream', 'WritableStreamDefaultWriter',
  'WritableStreamDefaultController', 'ByteLengthQueuingStrategy', 'CountQueuingStrategy', 'TextEncoderStream', 'TextDecoderStream',
  'CompressionStream', 'DecompressionStream',
] as const;

export function webStreamsModule(): Record<string, unknown> {
  const platform = globalThis as unknown as Record<string, unknown>;
  return Object.fromEntries(WEB_STREAM_NAMES.map((name) => [name, platform[name]]));
}
