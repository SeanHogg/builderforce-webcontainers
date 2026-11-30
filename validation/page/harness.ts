// The harness host page: the built package's entry points on `window.bf`, plus the few helpers every
// spec needs (boot a runtime, show its preview, run a command and collect its output). It is bundled
// by `scripts/build.mjs` and served by `server/harnessServer.mjs`; specs drive it with page.evaluate.
// Not type-checked (the bundle is built by esbuild): the specs assert on observable behaviour.
import * as web from '../../packages/browser/dist/index.js';
import * as app from '../../packages/browser/dist/app.js';
import * as agents from '../../packages/browser/dist/agents.js';
import * as recovery from '../../packages/browser/dist/recovery.js';
import * as check from '../../packages/browser/dist/check/index.js';
import * as security from '../../packages/browser/dist/security.js';

const cfg: any = (window as any).__BF;
const decoder = new TextDecoder();

type Proc = { handle: any; out: string; done: boolean; code?: number };
const rts: Record<string, any> = {};
const apps: Record<string, any> = {};
const procs: Record<number, Proc> = {};
const events: Record<string, any[]> = {};
const note = (name: string, value: any) => (events[name] ??= []).push(value);

/** Options every boot needs: where the runtime's files are served from, by mode. */
function baseOptions(mode: 'relay' | 'same', extra: any = {}, strict = false) {
  const node = { workerUrl: `${location.origin}/__bfwc/process-worker.js`, ...(extra.node ?? {}) };
  const mode_ = mode === 'relay' ? { relayUrl: strict ? cfg.strictRelayUrl : cfg.relayUrl } : { serviceWorkerUrl: '/__bfwc/sw.js', unprotectedSameOrigin: true };
  return { ...mode_, ...extra, node };
}

async function boot(name: string, opts: any = {}) {
  const { mode = cfg.isolated ? 'same' : 'relay', files, ...rest } = opts;
  // Options that name a function in the runtime are given as data by the specs and built here.
  if (rest.cdnProxy) rest.cdn = web.createProxyPackageCdn({ baseUrl: cfg.packageProxyUrl });
  delete rest.cdnProxy;
  const strict = rest.strictRelay === true;
  delete rest.strictRelay;
  if (rest.previewOrigin === 'per-app') rest.previewOrigin = web.previewOriginTemplate(cfg.previewOriginTemplate);
  const rt = await web.startPreviewRuntime({ id: name, ...baseOptions(mode, rest, strict) });
  rts[name] = rt;
  rt.onPreviewConsole((m: any) => note(`${name}:console`, m));
  rt.onError((e: any) => note(`${name}:error`, e));
  rt.onCspViolation((v: any) => note(`${name}:csp`, v));
  rt.onServerListening((s: any) => note(`${name}:server`, { port: s.port, url: s.url }));
  if (files) rt.writeTree(files);
  return { url: rt.url, supported: rt.profile().supported, reason: rt.profile().reason, profile: JSON.parse(JSON.stringify(rt.profile())) };
}

function showUrl(url: string, frameId = 'preview') {
  document.getElementById(frameId)?.remove();
  const frame = document.createElement('iframe');
  frame.id = frameId;
  frame.style.cssText = 'width:800px;height:600px;border:1px solid #999';
  frame.src = url;
  document.body.append(frame);
  return frame.src;
}

function show(name: string, path = '', frameId = 'preview') {
  document.getElementById(frameId)?.remove();
  const frame = document.createElement('iframe');
  frame.id = frameId;
  frame.style.cssText = 'width:800px;height:600px;border:1px solid #999';
  frame.src = new URL(path, rts[name].url).href;
  document.body.append(frame);
  return frame.src;
}

/** Start a process and keep its output; resolves to the pid at once. */
function start(name: string, command: string, args: string[] = [], options: any = {}) {
  const handle = rts[name].run(command, args, options);
  const proc: Proc = { handle, out: '', done: false };
  procs[handle.pid] = proc;
  void handle.combinedOutput.pipeTo(new WritableStream({ write: (chunk: any) => void (proc.out += typeof chunk === 'string' ? chunk : decoder.decode(chunk)) }));
  void handle.wait().then((code: number) => {
    proc.done = true;
    proc.code = code;
  });
  return handle.pid;
}

const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

async function waitFor(pid: number, timeoutMs = 120_000) {
  const proc = procs[pid];
  const started = Date.now();
  while (!proc.done && Date.now() - started < timeoutMs) await sleep(50);
  await sleep(30); // let the output stream drain
  return { code: proc.done ? proc.code : null, out: proc.out, timedOut: !proc.done };
}

async function run(name: string, command: string, args: string[] = [], options: any = {}) {
  return waitFor(start(name, command, args, options), options.timeoutMs);
}

async function request(name: string, port: number, req: any) {
  const res = await rts[name].request(port, req);
  if (!res) return null;
  return { status: res.status, headers: res.headers, body: decoder.decode(res.body ?? new Uint8Array()) };
}

/** An application over a booted runtime, every provider the package ships; start() is the caller's (specs observe the states). */
function createApp(name: string, spec: any, php: any = {}) {
  const rt = rts[name];
  const providers = [
    app.createNodeProvider(rt),
    app.createPgliteProvider(rt),
    app.createPythonProvider(rt, { fs: rt.fs, training: rt.pythonTraining }),
    app.createPhpProvider(rt, { fs: rt.fs, php, platform: rt.phpPlatform }),
    app.createRustProvider(rt, { fs: rt.fs }),
  ];
  const application = app.startApplicationRuntime(spec, { runtime: rt, providers });
  apps[name] = application;
  application.onStateChange((change: any) => note(`${name}:app`, change));
  application.onError((error: any) => note(`${name}:apperror`, { serviceId: error.serviceId, phase: error.phase, message: String(error.message) }));
  return application;
}

(window as any).bf = {
  cfg, web, app, agents, recovery, check, security, rts, apps, procs, events, createApp,
  boot, show, showUrl, start, waitFor, run, request, sleep,
  output: (pid: number) => procs[pid]?.out ?? '',
  done: (pid: number) => procs[pid]?.done ?? false,
  kill: (pid: number, signal?: string) => procs[pid]?.handle.kill(signal),
  isolated: () => ({ crossOriginIsolated, sab: typeof SharedArrayBuffer === 'function' }),
};
(window as any).bfReady = true;
