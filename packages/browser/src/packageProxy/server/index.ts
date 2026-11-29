/**
 * `@seanhogg/builderforce-webcontainers/package-proxy/server` — the reference
 * self-hosted package proxy (Node only): serves npm packages as ES modules from
 * your own infrastructure, to `createProxyPackageCdn({ baseUrl })`. Never imported
 * by the browser entry points. See README › Self-hosted package proxy.
 */
export { createPackageProxy, TRANSFORM_VERSION } from './service.js';
export type { PackageProxy, PackageProxyOptions, ProxyRequest, ProxyResult } from './service.js';
export { createPackageProxyServer } from './server.js';
export type { PackageProxyServer, PackageProxyServerOptions } from './server.js';
export { createDiskPackageCache } from './diskCache.js';
export { createNodeBundler } from './nodeBundler.js';
