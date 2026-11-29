import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { requestUrl, send } from '../../launcher/server/httpResponses.js';
import { createPackageProxy, type PackageProxyOptions } from './service.js';

export interface PackageProxyServerOptions extends PackageProxyOptions {
  /** Default 0 (any free port). */
  port?: number;
  /** Default 127.0.0.1. Bind a public address only behind your own TLS and access control. */
  host?: string;
}

export interface PackageProxyServer {
  /** `http://<host>:<port>`: put TLS (a reverse proxy) in front of it for anything but localhost. */
  readonly url: string;
  readonly port: number;
  close(): Promise<void>;
}

const CORS_PREFLIGHT = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

/** The package proxy over HTTP: GET/HEAD answered by `createPackageProxy`, everything else refused. */
export async function createPackageProxyServer(options: PackageProxyServerOptions): Promise<PackageProxyServer> {
  const proxy = createPackageProxy(options);
  const host = options.host ?? '127.0.0.1';
  const server: Server = createServer((req, res) => {
    if (req.method === 'OPTIONS') return send(req, res, 204, CORS_PREFLIGHT);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(req, res, 405, { Allow: 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Origin': '*' }, 'method not allowed');
    const url = requestUrl(req, 'http://proxy.invalid');
    if (!url) return send(req, res, 400, { 'Content-Type': 'text/plain; charset=utf-8' }, 'bad request');
    proxy.handle({ pathname: url.pathname, search: url.searchParams }).then(
      (result) => send(req, res, result.status, result.headers, result.body),
      (error: unknown) => {
        options.onError?.(error, `${req.method} ${url.pathname}`);
        send(req, res, 500, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' }, 'internal error');
      },
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, host, () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://${host.includes(':') ? `[${host}]` : host}:${port}`,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.(); // keep-alive connections would hold close() open (Node 18)
      }),
  };
}
