// The harness origin server: ONE https port, several origins told apart by Host/SNI, all signed by the
// launcher's own local CA (reused from the built package, never re-implemented).
//
//   localhost:P            non-isolated host page (relay mode, the shielded path)
//   iso.localhost:P        cross-origin-isolated host page (COOP/COEP; same-origin mode, so Atomics/SAB work)
//   127.0.0.1:P            the shared relay origin (relay.html, sw.js, process Workers)
//   <32 hex>.localhost:P   one origin per application (previewOrigin template)
//   pkg.localhost:P        TLS front for the `bfwc-package-proxy` CLI (set by `setPackageProxy`)
//   blocked.localhost:P    a "third party" the preview CSP must refuse (counts the hits it gets)
//
// Every runtime file (sw.js, relay.html, process-worker.js, ...) comes from the package's own build
// (`dist/assets.js`), under the headers of the package's own owner of them (`dist/previewHeaders.js`).
import { createServer } from 'node:https';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const VALIDATION_DIR = resolve(here, '..');
export const REPO_ROOT = resolve(VALIDATION_DIR, '..');
export const DIST = join(REPO_ROOT, 'packages', 'browser', 'dist');
export const BUILD_DIR = join(VALIDATION_DIR, '.build');

const fromDist = (path) => import(pathToFileURL(join(DIST, path)).href);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.gif': 'image/gif',
};
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const APP_HOST = /^[0-9a-f]{32}\.localhost$/;

/** Start the server. `caDir` holds the throwaway local CA (default: a fresh temp directory, never the user's). */
export async function startHarnessServer({ port = 0, caDir } = {}) {
  const { loadOrCreateLocalCa } = await fromDist('launcher/server/tls/localCa.js');
  const { createLeafCache } = await fromDist('launcher/server/tls/issueCert.js');
  const { createSniCallback } = await fromDist('launcher/server/tls/sni.js');
  const { loadLauncherAssets } = await fromDist('launcher/server/launcherAssets.js');
  const { previewHeaders, PREVIEW_WORKER_SCRIPTS } = await fromDist('previewHeaders.js');
  const assets = await loadLauncherAssets(DIST);
  const ca = await loadOrCreateLocalCa(caDir ?? (await mkdtemp(join(tmpdir(), 'bfwc-validate-ca-'))));
  const leaves = createLeafCache(ca);

  const ISO = { 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' };
  const plainHeaders = previewHeaders({ scriptType: MIME['.js'], workerScriptCache: 'no-cache' });
  const isoHeaders = previewHeaders({ scriptType: MIME['.js'], workerScriptCache: 'no-cache', embed: ISO });

  let actualPort = 0;
  let packageProxyTarget; // { hostname, port } of the real `bfwc-package-proxy`
  const blockedHits = [];
  const packageHits = [];
  /**
   * The service worker's CSP. The package's own (previewHeaders.serviceWorkerCsp: connect-src 'self') stops the worker fetching a CDN module
   * for its module cache; every origin but `strict.localhost` therefore serves the same CSP with the worker's CDN origins added, so the rest of
   * the matrix can run. `strict.localhost` serves the package's CSP untouched, and a dedicated case reports what that does.
   */
  const swCsp = () => `default-src 'none'; connect-src 'self' https://esm.sh ${origin('pkg.localhost')}`;
  const hostName = (req) => (req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
  const origin = (name) => `https://${name}:${actualPort}`;
  const classify = (name) => {
    if (name === 'localhost') return 'page';
    if (name === 'iso.localhost') return 'iso';
    if (name === '127.0.0.1') return 'relay';
    if (name === 'pkg.localhost') return 'pkg';
    if (name === 'blocked.localhost') return 'blocked';
    if (name === 'strict.localhost') return 'strict';
    return APP_HOST.test(name) ? 'app' : null;
  };

  const send = (res, status, headers, body) => {
    res.writeHead(status, headers);
    res.end(body);
  };
  const text = (res, status, message, headers = {}) => send(res, status, { 'Content-Type': 'text/plain; charset=utf-8', ...headers }, message);

  function serveFile(res, root, relative, headers) {
    const file = normalize(join(root, relative));
    if (file !== root && !file.startsWith(root + sep)) return text(res, 403, 'forbidden', headers);
    if (!existsSync(file) || !statSync(file).isFile()) return text(res, 404, 'not found', headers);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store', ...headers });
    createReadStream(file).pipe(res);
  }

  async function pageIndex(res, kind, headers) {
    const html = await readFile(join(BUILD_DIR, 'index.html'), 'utf8');
    const config = {
      kind,
      isolated: kind === 'iso',
      relayUrl: `${origin('127.0.0.1')}/__bfwc/relay.html`,
      strictRelayUrl: `${origin('strict.localhost')}/__bfwc/relay.html`,
      previewOriginTemplate: `https://{key}.localhost:${actualPort}`,
      packageProxyUrl: origin('pkg.localhost'),
      blockedOrigin: origin('blocked.localhost'),
      pageOrigin: origin('localhost'),
      isoOrigin: origin('iso.localhost'),
    };
    send(res, 200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store', ...headers }, html.replace('/*CONFIG*/', `window.__BF = ${JSON.stringify(config)};`));
  }

  /** `/__bfwc/*`: what an embedder's preview host serves, under the package's own headers. */
  function serveRuntimeFile(req, res, url, set, frameAncestors, faithfulSw = false) {
    const name = url.pathname.slice('/__bfwc/'.length);
    if (name === 'relay.html') return send(res, 200, set.relay(frameAncestors), assets.relayHtml);
    if (name === 'sw.js') return send(res, 200, faithfulSw ? set.serviceWorker() : { ...set.serviceWorker(), 'Content-Security-Policy': swCsp() }, assets.scripts['sw.js']);
    if (PREVIEW_WORKER_SCRIPTS.includes(name)) return send(res, 200, set.workerScript(), assets.scripts[name]);
    return text(res, 404, 'not found', set.document(req.headers.host, frameAncestors));
  }

  function forwardToPackageProxy(req, res) {
    if (!packageProxyTarget) return text(res, 503, 'package proxy not started');
    const upstream = httpRequest({ ...packageProxyTarget, path: req.url, method: req.method, headers: { accept: req.headers.accept ?? '*/*' } }, (reply) => {
      res.writeHead(reply.statusCode ?? 502, { ...reply.headers, 'Cross-Origin-Resource-Policy': 'cross-origin' });
      reply.pipe(res);
    });
    upstream.on('error', (error) => text(res, 502, String(error)));
    upstream.end();
  }

  async function handle(req, res) {
    const kind = classify(hostName(req));
    if (!kind) return text(res, 403, 'unknown host');
    const url = new URL(req.url ?? '/', `https://${req.headers.host}`);
    const frameAncestors = [origin('localhost'), origin('iso.localhost')];
    if (kind === 'pkg') {
      if (req.method === 'OPTIONS') return send(res, 204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Cross-Origin-Resource-Policy': 'cross-origin' });
      if (url.pathname === '/__hits') return send(res, 200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }, JSON.stringify(packageHits));
      packageHits.push(url.pathname);
      return forwardToPackageProxy(req, res);
    }
    if (kind === 'blocked') {
      if (url.pathname === '/__hits') return send(res, 200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }, JSON.stringify(blockedHits));
      blockedHits.push(url.pathname);
      return send(res, 200, { 'Content-Type': 'image/gif', 'Cross-Origin-Resource-Policy': 'cross-origin', 'Access-Control-Allow-Origin': '*' }, PIXEL);
    }
    if (kind === 'strict') {
      if (url.pathname.startsWith('/__bfwc/')) return serveRuntimeFile(req, res, url, plainHeaders, frameAncestors, true);
      return text(res, 404, 'not found', plainHeaders.document(req.headers.host, frameAncestors));
    }
    if (kind === 'relay' || kind === 'app') {
      if (url.pathname.startsWith('/__bfwc/')) return serveRuntimeFile(req, res, url, plainHeaders, frameAncestors);
      return text(res, 404, 'not found', plainHeaders.document(req.headers.host, frameAncestors));
    }
    // A host page: plain, or cross-origin isolated.
    const iso = kind === 'iso';
    const set = iso ? isoHeaders : plainHeaders;
    const pageHeaders = iso ? { 'Cross-Origin-Opener-Policy': 'same-origin', ...ISO } : {};
    if (url.pathname.startsWith('/__bfwc/')) return serveRuntimeFile(req, res, url, set, frameAncestors);
    if (url.pathname === '/' || url.pathname === '/h/index.html') return pageIndex(res, kind, pageHeaders);
    if (url.pathname.startsWith('/h/')) return serveFile(res, BUILD_DIR, url.pathname.slice(3), pageHeaders);
    if (url.pathname.startsWith('/dist/')) return serveFile(res, DIST, url.pathname.slice(6), pageHeaders);
    return text(res, 404, 'not found', pageHeaders);
  }

  const relayLeaf = leaves.issue('127.0.0.1');
  const server = createServer(
    { key: relayLeaf.keyPem, cert: relayLeaf.certPem, SNICallback: createSniCallback(leaves, (name) => classify(name) !== null) },
    (req, res) => {
      handle(req, res).catch((error) => {
        console.error(`[harness-server] ${req.method} ${req.url}: ${error?.message ?? error}`);
        if (!res.headersSent) text(res, 500, 'harness server error');
        else res.destroy();
      });
    },
  );
  await mkdir(BUILD_DIR, { recursive: true });
  await new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', ok);
  });
  actualPort = server.address().port;
  return {
    port: actualPort,
    origin,
    ca,
    blockedHits,
    setPackageProxy: (target) => void (packageProxyTarget = target),
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
