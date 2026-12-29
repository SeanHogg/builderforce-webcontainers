import { startEngineUsageReporter } from '../../node/usageReporter.js';
import { SQL_JS_URL, startValkey, valkeyModule, VALKEY_WASM_URL, type ByteSocket, type ValkeySettings } from './engine.js';

type SqlInit = () => Promise<Parameters<typeof startValkey>[2]>;
export type ValkeyMessage = { type: 'valkey-open'; settings: ValkeySettings } | { type: 'valkey-connect'; socket: ByteSocket } | { type: 'valkey-close' };
const scope = globalThis as unknown as { importScripts(url: string): void; initSqlJs: SqlInit; postMessage(data: unknown): void };

export function createValkeyWorker() {
  let engine: Awaited<ReturnType<typeof startValkey>> | undefined;
  let finish!: () => void;
  const closed = new Promise<void>(resolve => { finish = resolve; });
  const fatal = (reason: unknown) => scope.postMessage({ type: 'error', message: reason instanceof Error ? reason.message : String(reason) });
  async function run(settings: ValkeySettings) {
    const start = async () => {
      scope.importScripts(SQL_JS_URL);
      const response = await fetch(VALKEY_WASM_URL);
      if (!response.ok) throw new Error('Valkey WASM download failed: ' + response.status);
      const [module, sqlite] = await Promise.all([valkeyModule(await response.arrayBuffer()), scope.initSqlJs()]);
      engine = await startValkey(settings, module, sqlite, fatal);
      const stopUsage = startEngineUsageReporter(report => scope.postMessage({ type: 'usage', report }), engine.wasmBytes);
      scope.postMessage({ type: 'ready' });
      await closed;
      stopUsage();
      await engine.close();
      scope.postMessage({ type: 'closed' });
    };
    if (!settings.persistent) return start();
    if (!navigator.locks) throw new Error('Persistent Redis requires browser storage locks.');
    await navigator.locks.request('bfwc-valkey:' + settings.name, { ifAvailable: true }, async lock => {
      if (!lock) throw new Error('The persistent Redis resource is open in another session.');
      await start();
    });
  }
  return { receive(message: ValkeyMessage) {
    if (message.type === 'valkey-open') void run(message.settings).catch(fatal);
    else if (message.type === 'valkey-close') finish();
    else if (message.type === 'valkey-connect' && engine) void engine.serve(message.socket).catch(fatal);
  } };
}
