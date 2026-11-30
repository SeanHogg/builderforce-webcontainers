import { createEsmShCdnFactory, type PackageCdnFactory } from '@seanhogg/builderforce-webcontainers-core';

export interface ProxyPackageCdnOptions {
  /**
   * Where your package proxy is served (`https://packages.example.com`, or a path
   * prefix: `https://example.com/pkg`). https, or http for localhost.
   */
  baseUrl: string;
  /** Told of a pin that could not be resolved to an exact version and so is left out of `deps=`. Default `console.warn`. */
  warn?: (message: string) => void;
}

/** A proxy base URL that is safe to load modules from: https, or http on loopback. */
function checkedBase(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(`createProxyPackageCdn: "${baseUrl}" is not an absolute URL.`);
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error('createProxyPackageCdn: baseUrl must be https (http is allowed for localhost only).');
  if (url.search || url.hash) throw new Error('createProxyPackageCdn: baseUrl takes no query or fragment.');
  return url.href.replace(/\/+$/, '');
}

/**
 * The package CDN port, served by a self-hosted package proxy (see
 * `./package-proxy/server`, README › Self-hosted package proxy). The proxy speaks
 * the URL scheme the esm.sh CDN does (`/<name>@<range><subpath>?deps=…&dev`, and
 * `/<name>@<range>/package.json` for the manifests), so this is that CDN pointed at
 * `baseUrl`: the same version pins, nothing to maintain twice.
 * Its `origins` carry the proxy's origin into every preview's egress.
 */
export function createProxyPackageCdn(options: ProxyPackageCdnOptions): PackageCdnFactory {
  return createEsmShCdnFactory({ origin: checkedBase(options.baseUrl), exactPinsOnly: true, warn: options.warn });
}
