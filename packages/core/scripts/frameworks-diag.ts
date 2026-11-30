/**
 * Framework start-up diagnostics (needs the network): the SvelteKit restart at
 * `/` for comparison, and where Nuxt 4 start-up waits. Prints, never asserts —
 * which is why it is a script and not a test (it sits outside the vitest glob).
 *
 *   cd packages/core && npx vite-node scripts/frameworks-diag.ts [sveltekit|nuxt|nuxt-spin]
 *
 * With no argument sveltekit and nuxt run. `nuxt-spin` (explicit only) profiles where `nuxt dev` spins:
 * the child runs under --inspect and a CPU profile plus stack snapshots are taken over the DevTools protocol.
 */
import { kernelWith } from '../tests/node/helpers.js';
import { createMemoryCache } from '../src/installer/registry.js';
import type { Kernel } from '../src/system/kernel.js';
import { fileURLToPath } from 'node:url';
import { profileSpinningChild, viteNodeEntry } from './inspectorProfile.js';

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Record the last file-system reads and every fetch, to see what start-up touched last. */
function trace(kernel: Kernel) {
  const reads: string[] = [];
  const fs = kernel.fs as unknown as Record<string, (path: string, ...rest: unknown[]) => unknown>;
  for (const method of ['readFile', 'isFile', 'isDirectory', 'readdir']) {
    const original = fs[method]!.bind(kernel.fs);
    fs[method] = (path, ...rest) => {
      if (!String(path).includes('/.next/cache/')) reads.push(`${method} ${path}`); // the build cache is written constantly and would push out what start-up read
      if (reads.length > 400) reads.shift();
      return original(path, ...rest);
    };
  }
  return reads;
}

async function collect(stream: ReadableStream<string>, into: { log: string }) {
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    into.log += value;
  }
}

async function install(kernel: Kernel, cwd: string) {
  const out = { log: '' };
  const proc = kernel.run('npm', ['install'], { cwd });
  const reading = collect(proc.combinedOutput, out);
  const code = await proc.wait();
  await reading;
  console.log(`--- npm install in ${cwd}: exit ${code}\n${out.log.slice(-3000)}`);
}

/** SvelteKit at / (expected: phantom restarts). */
async function sveltekit(): Promise<void> {
  const kernel = kernelWith({
    'package.json': JSON.stringify({ name: 'kit-app', type: 'module', scripts: { dev: 'vite dev' }, devDependencies: { '@sveltejs/kit': '^2.20.0', '@sveltejs/adapter-auto': '^6.0.0', '@sveltejs/vite-plugin-svelte': '^5.0.0', svelte: '^5.25.0', vite: '^6.2.0' } }),
    'svelte.config.js': `import adapter from '@sveltejs/adapter-auto';\nexport default { kit: { adapter: adapter() } };\n`,
    'vite.config.js': `import { sveltekit } from '@sveltejs/kit/vite';\nimport { defineConfig } from 'vite';\nexport default defineConfig({ plugins: [sveltekit()] });\n`,
    'src/app.html': '<!doctype html><html><head>%sveltekit.head%</head><body><div>%sveltekit.body%</div></body></html>\n',
    'src/routes/+page.svelte': '<h1>Hello from kit</h1>\n',
  }, { packageCache: createMemoryCache() });
  await install(kernel, '/');
  const out = { log: '' };
  const dev = kernel.run('npm', ['run', 'dev'], { cwd: '/' });
  const reading = collect(dev.combinedOutput, out);
  await settle(30_000);
  dev.kill();
  await reading;
  console.log(`--- SvelteKit at /, 30 s of output:\n${out.log}`);
}

/** Nuxt 4 start-up. */
async function nuxt(): Promise<void> {
  const root = '/home/project';
  const kernel = kernelWith({}, {
    packageCache: createMemoryCache(),
    fetch: (input, init) => {
      console.log(`[fetch] ${init?.method ?? 'GET'} ${String(input)}`);
      return globalThis.fetch(input, init);
    },
  });
  kernel.fs.writeTree({
    'package.json': JSON.stringify({ name: 'nuxt-app', type: 'module', private: true, scripts: { dev: 'nuxt dev --no-fork' }, dependencies: { nuxt: process.env.NUXT_RANGE ?? '^4.0.0', vue: '^3.5.0' } }),
    'app/app.vue': '<template><h1>Hello from nuxt</h1></template>\n',
    'nuxt.config.ts': 'export default defineNuxtConfig({ devtools: { enabled: false }, telemetry: false });\n',
  }, root);
  await install(kernel, root);
  console.log(`--- top-level oxc packages: ${kernel.fs.readdir(`${root}/node_modules`).filter((n) => n.includes('oxc')).join(', ')}`);
  console.log(`--- @oxc-parser: ${kernel.fs.readdir(`${root}/node_modules/@oxc-parser`).join(', ')}`);

  const reads = trace(kernel);
  let listening = 'never';
  kernel.servers.onListening(({ port }) => (listening = String(port)));
  const out = { log: '' };
  const dev = kernel.run('npm', ['run', 'dev'], { cwd: root, env: { DEBUG: 'nuxt:*', CONSOLA_LEVEL: '5', NUXT_TELEMETRY_DISABLED: '1' } });
  const reading = collect(dev.combinedOutput, out);
  await settle(90_000);
  console.log(`--- Nuxt 4: listening on ${listening}; output:\n${out.log}`);
  console.log(`--- last file-system reads (oldest first):\n${reads.slice(-150).join('\n')}`);
  dev.kill();
  await Promise.race([reading, settle(5_000)]);
}

/** A server that waits for `drain` after a write returns false (what Next's response writer does). */
async function drain(): Promise<void> {
  const kernel = kernelWith({
    'server.js': `
const http = require('http');
http.createServer(async (req, res) => {
  res.writeHead(200);
  for (let i = 0; i < 5; i++) {
    const ok = res.write(Buffer.alloc(20000, 'a'));
    console.log('write', i, ok);
    if (!ok) { await new Promise((resolve) => res.once('drain', resolve)); console.log('drained', i); }
  }
  res.end('done');
}).listen(3000);
`,
  });
  const out = { log: '' };
  const proc = kernel.run('node', ['server.js']);
  const reading = collect(proc.combinedOutput, out);
  await settle(1000);
  const res = await Promise.race([kernel.request(3000, { url: '/' }), settle(5000).then(() => undefined)]);
  console.log(`--- response: ${res ? `${res.status}, ${res.body.length} bytes` : 'none after 5 s'}\n${out.log}`);
  proc.kill();
  await Promise.race([reading, settle(1000)]);
}

/** React 19 server rendering on its own (web streams, `use`, Suspense), to tell a React/runtime fault from a Next one. */
async function react19(): Promise<void> {
  const root = '/home/project';
  const kernel = kernelWith({}, { packageCache: createMemoryCache() });
  kernel.fs.writeTree({
    'package.json': JSON.stringify({ name: 'r19', type: 'module', dependencies: { react: '19.0.0', 'react-dom': '19.0.0' } }),
    'edge.mjs': `
import { createElement as h, Suspense, use } from 'react';
import { renderToReadableStream } from 'react-dom/server.edge';
const read = async (stream) => { const reader = stream.getReader(); const decoder = new TextDecoder(); let text = ''; for (;;) { const { value, done } = await reader.read(); if (done) return text; text += decoder.decode(value); } };
const slow = new Promise((resolve) => setTimeout(() => resolve('late'), 50));
const Late = () => h('i', null, use(slow));
const tree = h('div', null, h('h1', null, 'plain'), h(Suspense, { fallback: 'loading' }, h(Late)));
const stream = await renderToReadableStream(tree);
console.log('edge: ' + await read(stream));
`,
    'node.mjs': `
import { createElement as h } from 'react';
import { renderToPipeableStream } from 'react-dom/server';
import { PassThrough } from 'node:stream';
await new Promise((resolve) => {
  const out = new PassThrough(); let text = '';
  out.on('data', (c) => (text += c)); out.on('end', () => { console.log('node: ' + text); resolve(); });
  renderToPipeableStream(h('p', null, 'hi'), { onShellReady() { this.pipe?.(out); } }).pipe(out);
});
`,
  }, root);
  await install(kernel, root);
  for (const script of ['edge.mjs', 'node.mjs']) {
    const out = { log: '' };
    const proc = kernel.run('node', [script], { cwd: root });
    const reading = collect(proc.combinedOutput, out);
    const code = await Promise.race([proc.wait(), settle(20_000).then(() => 'timeout')]);
    if (code === 'timeout') proc.kill();
    await Promise.race([reading, settle(2_000)]);
    console.log(`--- ${script}: exit ${code}\n${out.log}`);
  }
}

/** Log lines inserted into Next's own server path (diagnosis only: the VFS copy, never the package). 'after' puts one in a function body, 'before' ahead of a statement. */
const NEXT_PROBES: Record<string, [anchor: string, label: string, where: 'before' | 'after' | 'replace'][]> = {
  'load-components.js': [
    ['async function loadComponentsImpl({ distDir, page, isAppPath, isDev }) {', 'loadComponentsImpl', 'after'],
    ['const ComponentMod = await (0, _require.requirePage)(page, distDir, isAppPath);', 'before requirePage', 'before'],
    ['const Component = (0, _interopdefault.interopDefault)(ComponentMod);', 'after requirePage', 'before'],
  ],
  // Wrap ReadableStream so every stream logs its start/pull/cancel (and enqueue/close/error on its controller).
  '../compiled/next-server/app-page.runtime.dev.js': [
    ['res.flushHeaders(),', 'res.flushHeaders(console.log("[probe] flushHeaders drain="+res.listenerCount("drain")+" close="+res.listenerCount("close")+" names="+res.eventNames().join()+" on="+String(res.on).slice(0,160)+" own="+Object.getOwnPropertyNames(res).join())),', 'replace'],
    ['let ok=res.write(chunk);', 'let ok=res.write(chunk);console.log("[probe] write chunk, ok="+ok);', 'replace'],
    ['ok||(await drained.promise', 'ok||(console.log("[probe] backpressure: waiting for drain; "+JSON.stringify({needDrain:res.writableNeedDrain,length:res.writableLength,writing:res._writableState.writing,queued:res._writableState.queue.length,ended:res.writableEnded,destroyed:res.destroyed,corked:res.writableCorked})),res.once("drain",()=>console.log("[probe] drain event")),await drained.promise', 'replace'],
    [
      '(()=>{var __webpack_modules__={',
      `(()=>{const O=globalThis.ReadableStream;let n=0;globalThis.ReadableStream=class extends O{constructor(src,strat){const id=++n;let s=src;if(src&&typeof src==='object'){s=Object.assign(Object.create(Object.getPrototypeOf(src)),src);const tag=(k)=>'[rs'+id+(src.type?' '+src.type:'')+'] '+k;const wrap=(c)=>{if(c&&!c.__w){c.__w=1;for(const m of ['enqueue','close','error']){const f=c[m];if(typeof f==='function')c[m]=function(...a){console.log(tag(m)+(m==='enqueue'&&a[0]&&a[0].length!==undefined?' len='+a[0].length:''));return f.apply(this,a)}}}};for(const k of ['start','pull','cancel']){if(typeof src[k]==='function')s[k]=function(...a){console.log(tag(k));if(k!=='cancel')wrap(a[0]);return src[k].apply(src,a)}}}super(s,strat)}};var __webpack_modules__={`,
      'replace',
    ],
  ],
  'stream-utils/node-web-streams-helper.js': [
    ['async function streamToString(stream) {', 'streamToString start', 'after'],
    ['string += decoder.decode();', 'streamToString end', 'before'],
    ['string += decoder.decode(chunk, {', 'streamToString chunk', 'before'],
    ['async function startPulling(controller) {', 'startPulling', 'after'],
    ['await (0, _scheduler.atLeastOneTask)();', 'startPulling: after atLeastOneTask', 'after'],
    ['const { done, value } = await reader.read();', 'startPulling: read', 'after'],
    ['function chainStreams(...streams) {', 'chainStreams', 'after'],
  ],
  'send-payload.js': [
    ['await result.pipeToNodeResponse(res);', 'sendRenderResult: pipeToNodeResponse', 'before'],
  ],
  'pipe-readable.js': [
    ['async function pipeToNodeResponse(readable, res, waitUntilForEnd) {', 'pipeToNodeResponse', 'after'],
    ['res.flushHeaders();', 'flushHeaders', 'before'],
    ['const ok = res.write(chunk);', 'write chunk', 'before'],
    ['if (res.writableFinished) return;\n            res.end();', 'close: res.end', 'before'],
  ],
  'base-server.js': [
    ['async renderToResponseWithComponentsImpl({ req, res, pathname, renderOpts: opts }, { components, query }) {', 'renderToResponseWithComponentsImpl', 'after'],
    ['async renderPageComponent(ctx, bubbleNoFallback) {', 'renderPageComponent', 'after'],
    ['result = await module1.render(req, res, context);', 'before module.render', 'before'],
    ['const { metadata } = result;', 'after module.render', 'before'],
    ['const cacheEntry = await this.responseCache.get(ssgCacheKey, responseGenerator, {', 'responseCache.get', 'before'],
    ['const finished = await onCacheEntry({', 'onCacheEntry', 'before'],
    ['if (isPrefetchRSCRequest && typeof segmentPrefetchHeader', 'after responseCache.get', 'before'],
    ['if (payload === null) {', 'pipeImpl: payload ready', 'before'],
    ['await this.sendRenderResult(req, res, {', 'pipeImpl: sendRenderResult', 'before'],
    ['await (0, _sendresponse.sendResponse)(req, res, new Response(cachedData.body, {', 'sendResponse (page)', 'before'],
  ],
};

function probe(kernel: Kernel, root: string): void {
  for (const [name, probes] of Object.entries(NEXT_PROBES)) {
    const file = `${root}/node_modules/next/dist/server/${name}`; // name is relative to dist/server
    let source = kernel.fs.readText(file)!;
    for (const [anchor, label, where] of probes) {
      if (!source.includes(anchor)) console.log(`[probe] anchor missing in ${name}: ${label}`);
      const line = `console.log(${JSON.stringify(`[probe] ${label}`)});`;
      source = source.split(anchor).join(where === 'replace' ? label : where === 'after' ? anchor + line : line + anchor);
    }
    kernel.fs.writeFile(file, source);
  }
}

/** Next 15.1.3 `next dev`: where start-up stops (the first request is made after the server listens). */
async function next15(): Promise<void> {
  const root = '/home/project';
  const kernel = kernelWith({}, {
    packageCache: createMemoryCache(),
    fetch: (input, init) => {
      console.log(`[fetch] ${init?.method ?? 'GET'} ${String(input)}`);
      return globalThis.fetch(input, init);
    },
  });
  kernel.servers.onPortChange((change) => console.log(`[port] ${change.type} ${change.port}`));
  kernel.fs.writeTree({
    'package.json': JSON.stringify({ name: 'next-app', scripts: { dev: 'next dev' }, dependencies: { next: '15.1.3', react: '19.0.0', 'react-dom': '19.0.0' } }),
    'app/layout.js': `export default function Layout({ children }) { return <html><body>{children}</body></html>; }\n`,
    'app/page.js': `export default function Page() { return <h1 id="next">Hello from next</h1>; }\n`,
  }, root);
  await install(kernel, root);
  if (process.env.NEXT_PROBES) probe(kernel, root);
  const reads = trace(kernel);
  let listening = 'never';
  kernel.servers.onListening(({ port }) => (listening = String(port)));
  const out = { log: '' };
  const started = Date.now();
  const stamp = () => `[${((Date.now() - started) / 1000).toFixed(0)}s]`;
  const dev = kernel.run('npm', ['run', 'dev'], { cwd: root, env: { NEXT_TELEMETRY_DISABLED: '1', ...(process.env.NEXT_DEBUG ? { DEBUG: process.env.NEXT_DEBUG } : {}) } });
  const reading = (async () => {
    const reader = dev.combinedOutput.getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      out.log += value;
      console.log(`${stamp()} ${String(value).trimEnd()}`);
    }
  })();
  let first = 'no response';
  let requested = false;
  const deadline = Number(process.env.NEXT_DIAG_SECONDS ?? 300) * 1000;
  while (Date.now() - started < deadline && first === 'no response') {
    await settle(10_000);
    console.log(`${stamp()} heartbeat (listening: ${listening}, request ${requested ? 'sent' : 'not sent'})`);
    if (listening === 'never' || requested) continue;
    requested = true;
    void kernel
      .request(Number(listening), { url: '/' })
      .then((res) => {
        console.log(`${stamp()} GET / -> ${res?.status}`);
        if (res?.status === 200) first = `200 after ${stamp()}`;
      })
      .catch((error: unknown) => console.log(`${stamp()} GET / failed: ${error instanceof Error ? error.stack : String(error)}`));
  }
  console.log(`--- Next 15: listening on ${listening}; first page: ${first}`);
  console.log(`--- last file-system reads (oldest first):\n${reads.slice(-60).join('\n')}`);
  dev.kill();
  await Promise.race([reading, settle(5_000)]);
}

/**
 * Where `nuxt dev` spins: the same start-up as `nuxt`, in a child under `--inspect`,
 * profiled from here once the install is done (a spinning thread cannot profile or
 * time itself; see inspectorProfile.ts). Writes `nuxt-spin.cpuprofile` in the working directory.
 */
async function nuxtSpin(): Promise<void> {
  await profileSpinningChild([viteNodeEntry(), fileURLToPath(import.meta.url), 'nuxt'], {
    startAfter: /--- top-level oxc packages/,
    settleMs: 25_000,
    durationMs: 10_000,
    outFile: 'nuxt-spin.cpuprofile',
  });
}

/** Where `next dev` (15) spins: the `next15` start-up in a child under `--inspect`, profiled once the install is done. Writes `next15-spin.cpuprofile`. */
async function next15Spin(): Promise<void> {
  await profileSpinningChild([viteNodeEntry(), fileURLToPath(import.meta.url), 'next15'], {
    startAfter: /heartbeat \(listening: \d+, request sent\)/,
    settleMs: 70_000,
    durationMs: 10_000,
    outFile: 'next15-spin.cpuprofile',
  });
}

const RUNS: Record<string, () => Promise<void>> = { sveltekit, nuxt, next15, react19, drain, 'next15-spin': next15Spin, 'nuxt-spin': nuxtSpin };
const wanted = process.argv.slice(2);
for (const name of wanted.length ? wanted : ['sveltekit', 'nuxt']) {
  const run = RUNS[name];
  if (!run) throw new Error(`Unknown diagnostic "${name}"; one of: ${Object.keys(RUNS).join(', ')}.`);
  await run();
}
process.exit(0);
