import { WasmHost } from './vendor/engine.js';
import { databaseStorage, openPersistentState, type SqlDatabase } from './storage.js';

const revision = '695e4717f00faa75e2e6d9620d25d26e2295127f';
export const VALKEY_WASM_URL = `https://cdn.jsdelivr.net/gh/vaishnav-mk/vado@${revision}/packages/wasm/valkey/valkey.wasm`;
const digest = '9f0b22ff779a9f1a795a62e5579e0d7ad1cef8a557835046b98c4dd9b6a8e9b2';
export const SQL_JS_URL = 'https://cdn.jsdelivr.net/npm/sql.js@1.14.1/dist/sql-asm.js';
export interface ValkeySettings { name: string; persistent: boolean; password: string; maxMemoryMb: number }
interface SqlModule { Database: new (data?: Uint8Array) => SqlDatabase }
export interface ByteSocket { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> }

export async function valkeyModule(bytes: ArrayBuffer) {
  const computed = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(computed, byte => byte.toString(16).padStart(2, '0')).join('') !== digest) throw new Error('Valkey module integrity check failed.');
  return WebAssembly.compile(bytes);
}

/** Start Valkey under its own host Worker. Every client reply follows the native AOF commit. */
export async function startValkey(settings: ValkeySettings, wasm: WebAssembly.Module, sqlite: SqlModule, fatal: (error: unknown) => void) {
  const state = settings.persistent ? await openPersistentState(settings.name) : undefined;
  const db = new sqlite.Database(await state?.read());
  const args = ['--port', '6379', '--bind', '127.0.0.1', '--dir', '/data', '--save', '', '--logfile', '', '--loglevel', 'warning',
    '--maxmemory', Math.floor(settings.maxMemoryMb * 1024 * 1024).toString(), '--maxmemory-policy', 'noeviction',
    '--user', 'default', 'on', '>' + settings.password, '~*', '&*', '+@all', '-@admin', '-@dangerous', '-@scripting', '+info', '+client|setname', '+client|setinfo', '+client|list',
    '--appendonly', settings.persistent ? 'yes' : 'no', '--appendfsync', 'always', '--appenddirname', 'aof', '--auto-aof-rewrite-percentage', '0'];
  let engine: WasmHost;
  let committed = Promise.resolve();
  let lastWrite = -1;
  function commit() {
    if (!state) return committed;
    engine.flushFiles();
    const generation = engine.stats().vfs.writes;
    if (generation === lastWrite) return committed;
    lastWrite = generation;
    const image = db.export();
    committed = committed.then(() => state.write(image));
    return committed;
  }
  try {
    engine = new WasmHost(wasm, databaseStorage(db), { args, log() {}, fatal });
  } catch (error) { db.close(); state?.close(); throw error; }
  return {
    wasmBytes: () => engine.stats().wasmMemoryBytes,
    serve(socket: ByteSocket) {
      const writer = socket.writable.getWriter();
      const output = new WritableStream<Uint8Array>({
        async write(bytes) {
          // Valkey emits replies synchronously inside its event loop. Make the durability
          // check after that pass, when all native AOF bytes for those replies are available.
          try { await Promise.resolve(); await commit(); }
          catch (error) { fatal(error); throw error; }
          await writer.write(bytes);
        },
        close: () => writer.close(),
      });
      return engine.serve({ readable: socket.readable, writable: output });
    },
    async close() {
      try { await engine.drain(); await commit(); }
      finally { state?.close(); db.close(); }
    },
  };
}
