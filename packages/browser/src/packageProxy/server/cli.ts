#!/usr/bin/env node
/**
 * `bfwc-package-proxy` — run the reference package proxy:
 *   bfwc-package-proxy [--port 8787] [--host 127.0.0.1] [--cache-dir ./.bfwc-package-proxy]
 *                      [--registry https://registry.npmjs.org] [--base-path /pkg]
 */
import { parseArgs } from 'node:util';
import { createDiskPackageCache } from './diskCache.js';
import { createNodeBundler } from './nodeBundler.js';
import { createPackageProxyServer } from './server.js';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '8787' },
    host: { type: 'string', default: '127.0.0.1' },
    'cache-dir': { type: 'string', default: './.bfwc-package-proxy' },
    registry: { type: 'string' },
    'base-path': { type: 'string' },
  },
});

const server = await createPackageProxyServer({
  port: Number(values.port),
  host: values.host,
  registry: values.registry,
  basePath: values['base-path'],
  cache: createDiskPackageCache(values['cache-dir']!),
  bundler: await createNodeBundler(),
  onError: (error, context) => console.error(`[package-proxy] ${context}: ${error instanceof Error ? error.message : String(error)}`),
});
console.log(`[package-proxy] listening on ${server.url}`);
