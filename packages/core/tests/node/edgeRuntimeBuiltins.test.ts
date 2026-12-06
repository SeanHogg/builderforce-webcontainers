/**
 * What Next.js's Edge runtime (`next/dist/compiled/@edge-runtime/primitives/load.js`, the sandbox middleware runs in) takes from
 * Node's built-in modules, member by member: each must be there, or its loader throws "Attempt to export a nullable value"
 * on every request. `worker_threads.markAsUncloneable` is left out: Node 22 added it, and the loader has a fallback for Node 20.
 */
import { describe, expect, it } from 'vitest';
import { isAscii, isUtf8, resolveObjectURL } from '../../src/node/buffer.js';
import { createEventsModule } from '../../src/node/events.js';
import { createZlibModule } from '../../src/node/zlib.js';
import { runNode } from './helpers.js';

const EDGE_RUNTIME_IMPORTS: Readonly<Record<string, readonly string[]>> = {
  buffer: ['Blob', 'File', 'Buffer', 'atob', 'btoa', 'isUtf8', 'resolveObjectURL'],
  'stream/web': ['ReadableStream', 'ReadableStreamDefaultReader', 'ReadableStreamBYOBReader', 'TransformStream', 'WritableStream', 'WritableStreamDefaultWriter', 'TextEncoderStream', 'TextDecoderStream'],
  stream: ['Readable', 'Writable', 'Transform', 'PassThrough', 'pipeline', 'finished', 'isErrored', 'isDisturbed'],
  async_hooks: ['AsyncResource'],
  console: ['Console'],
  events: ['EventEmitter', 'getMaxListeners', 'setMaxListeners', 'getEventListeners', 'defaultMaxListeners'],
  http: ['IncomingMessage', 'STATUS_CODES'],
  worker_threads: ['MessagePort'],
  string_decoder: ['StringDecoder'],
  url: ['URL'],
  zlib: ['createInflateRaw', 'Z_DEFAULT_WINDOWBITS'],
  'util/types': ['isArrayBuffer', 'isUint8Array'],
  util: ['promisify', 'types', 'inspect'],
  querystring: ['stringify'],
  perf_hooks: ['performance'],
  crypto: ['webcrypto'],
  diagnostics_channel: ['channel'],
  module: ['createRequire'],
};

describe('the built-in members the Edge runtime loader takes', () => {
  it('regression: every one is non-null in a node process (a missing one fails every middleware request)', async () => {
    const script = `const table = ${JSON.stringify(EDGE_RUNTIME_IMPORTS)}; const missing = [];
      for (const [name, members] of Object.entries(table)) { const mod = require(name); for (const member of members) if (mod[member] == null) missing.push(name + '.' + member); }
      console.log(JSON.stringify(missing));`;
    const { output, code } = await runNode({ 'index.js': script });
    expect(output).toBe('[]\n');
    expect(code).toBe(0);
  });
});

describe('the members added for it', () => {
  it('buffer.isUtf8 and isAscii judge bytes as Node does', () => {
    expect(isUtf8(new TextEncoder().encode('héllo'))).toBe(true);
    expect(isUtf8(new Uint8Array([0xc3, 0x28]))).toBe(false);
    expect(isAscii(new TextEncoder().encode('hello'))).toBe(true);
    expect(isAscii(new TextEncoder().encode('héllo'))).toBe(false);
    expect(isUtf8(new Uint8Array([0x61, 0x62]).buffer)).toBe(true);
  });

  it('buffer.resolveObjectURL resolves no URL it did not make', () => {
    expect(resolveObjectURL('blob:nodedata:1234')).toBeUndefined();
  });

  it('events.getMaxListeners/setMaxListeners work on emitters and on platform EventTargets (an AbortSignal)', () => {
    const events = createEventsModule() as { EventEmitter: new () => { listeners(name: string): unknown[]; on(name: string, f: () => void): void }; getMaxListeners(t: unknown): number; setMaxListeners(n: number, ...t: unknown[]): void; getEventListeners(t: unknown, name: string): unknown[]; defaultMaxListeners: number };
    const signal = new AbortController().signal;
    expect(events.getMaxListeners(signal)).toBe(events.defaultMaxListeners);
    events.setMaxListeners(1500, signal);
    expect(events.getMaxListeners(signal)).toBe(1500);
    const emitter = new events.EventEmitter();
    events.setMaxListeners(3, emitter);
    expect(events.getMaxListeners(emitter)).toBe(3);
    const listener = () => undefined;
    emitter.on('x', listener);
    expect(events.getEventListeners(emitter, 'x')).toEqual([listener]);
    expect(events.getEventListeners(signal, 'abort')).toEqual([]);
    expect(() => events.setMaxListeners(-1, emitter)).toThrow(RangeError);
  });

  it('zlib has its Z_ constants on the module too, the window bits among them', () => {
    const zlib = createZlibModule() as Record<string, unknown> & { constants: Record<string, number> };
    expect(zlib.Z_DEFAULT_WINDOWBITS).toBe(15);
    expect(zlib.Z_FINISH).toBe(zlib.constants.Z_FINISH);
  });
});
