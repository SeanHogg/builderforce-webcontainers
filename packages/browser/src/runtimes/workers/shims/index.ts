/**
 * The modules a bundled Worker imports from the platform, as JavaScript source
 * the bundler inlines (they run inside the Node runtime, so they are text here,
 * not code this package loads). `cloudflare:workers` and `@cloudflare/containers`
 * are what the Worker's own imports resolve to; the `bfwc:*` modules are the
 * runtime's: the HTTP server, the bindings, the persistence they share and the
 * WebSocket pair.
 */
import { BINDINGS_SOURCE } from './bindingsSource.js';
import { CLOUDFLARE_WORKERS_SOURCE } from './cloudflareWorkersSource.js';
import { CONTAINERS_SOURCE } from './containersSource.js';
import { SERVER_SOURCE } from './serverSource.js';
import { STORE_SOURCE } from './storeSource.js';
import { WEBSOCKET_SOURCE } from './webSocketSource.js';

/** A virtual directory no project file can be in. */
export const SHIM_ROOT = '/.bfwc/shims';

const MODULES: ReadonlyArray<{ specifier: string; file: string; source: string }> = [
  { specifier: 'cloudflare:workers', file: 'cloudflare-workers.js', source: CLOUDFLARE_WORKERS_SOURCE },
  { specifier: '@cloudflare/containers', file: 'containers.js', source: CONTAINERS_SOURCE },
  { specifier: 'bfwc:server', file: 'server.js', source: SERVER_SOURCE },
  { specifier: 'bfwc:bindings', file: 'bindings.js', source: BINDINGS_SOURCE },
  { specifier: 'bfwc:store', file: 'store.js', source: STORE_SOURCE },
  { specifier: 'bfwc:websocket', file: 'websocket.js', source: WEBSOCKET_SOURCE },
];

/** Import specifier → the shim's path. */
export const SHIM_ALIASES: Readonly<Record<string, string>> = Object.fromEntries(MODULES.map((entry) => [entry.specifier, `${SHIM_ROOT}/${entry.file}`]));

/** Shim path → its source. */
export const SHIM_SOURCES: Readonly<Record<string, string>> = Object.fromEntries(MODULES.map((entry) => [`${SHIM_ROOT}/${entry.file}`, entry.source]));
