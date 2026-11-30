/**
 * Profile a child that is CPU-bound and never yields (the in-process `nuxt dev`
 * that spins: no output, timers never fire). A profiler in the same thread cannot
 * stop, and a timer there never runs, so the child is started under `--inspect`
 * and driven from here, over the DevTools protocol: V8 serves `Profiler.*` and
 * `Debugger.pause` through an interrupt, which lands inside a busy loop.
 *
 * Prints, never asserts (a diagnostic script, outside the vitest glob). Needs
 * Node 22+ for the global `WebSocket`.
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

export interface SpinProfileOptions {
  /** Wait for this in the child's output, then `settleMs` more, before sampling (start-up reached the spin). */
  startAfter: RegExp;
  settleMs: number;
  /** How long the CPU profile runs. */
  durationMs: number;
  /** Where the `.cpuprofile` is written (open it in Chrome DevTools or speedscope). */
  outFile: string;
  /** How many `Debugger.pause` stack snapshots follow the profile. */
  stacks?: number;
}

interface CallFrame {
  functionName: string;
  url: string;
  lineNumber: number;
}
interface ProfileNode {
  id: number;
  callFrame: CallFrame;
}
interface CpuProfile {
  nodes: ProfileNode[];
  samples: number[];
  timeDeltas: number[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const where = (f: CallFrame) => `${f.functionName || '(anonymous)'} ${f.url || '(native)'}:${f.lineNumber + 1}`;

/** vite-node's own entry (the script is launched with `node --inspect`, not through `npx`, so the flag reaches the right process). */
export function viteNodeEntry(): string {
  const entry = createRequire(createRequire(import.meta.url).resolve('vitest/package.json')).resolve('vite-node');
  const at = entry.replace(/\\/g, '/').lastIndexOf('/node_modules/vite-node/');
  if (at < 0) throw new Error(`Cannot find vite-node's folder from ${entry}.`);
  return `${entry.slice(0, at)}/node_modules/vite-node/vite-node.mjs`;
}

/** A minimal DevTools protocol client over the global WebSocket. */
async function connect(url: string) {
  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve());
    socket.addEventListener('error', () => reject(new Error(`Cannot connect to ${url}`)));
  });
  let id = 0;
  const pending = new Map<number, (result: unknown) => void>();
  const events = new Map<string, ((params: unknown) => void)[]>();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: unknown };
    if (message.id !== undefined) pending.get(message.id)?.(message.error ? { error: message.error.message } : message.result);
    else if (message.method) for (const l of events.get(message.method) ?? []) l(message.params);
  });
  return {
    send: <T>(method: string, params: object = {}) => new Promise<T>((resolve) => (pending.set(++id, resolve as (r: unknown) => void), socket.send(JSON.stringify({ id, method, params })))),
    once: <T>(method: string) => new Promise<T>((resolve) => events.set(method, [...(events.get(method) ?? []), (params) => resolve(params as T)])),
    close: () => socket.close(),
  };
}

/** Milliseconds of self time per function, highest first. */
export function selfTimes(profile: CpuProfile): [string, number][] {
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  const totals = new Map<string, number>();
  profile.samples.forEach((nodeId, i) => {
    const key = where(byId.get(nodeId)!.callFrame);
    totals.set(key, (totals.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000);
  });
  return [...totals].sort((a, b) => b[1] - a[1]);
}

/** Run `args` (a node script) under `--inspect`, and once its output matches `startAfter`, profile and sample where it is. */
export async function profileSpinningChild(args: string[], options: SpinProfileOptions): Promise<void> {
  const child = spawn(process.execPath, ['--inspect=127.0.0.1:0', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let endpoint: ((url: string) => void) | undefined;
  const listening = new Promise<string>((resolve) => (endpoint = resolve));
  const reached = new Promise<void>((resolve) => {
    const take = (chunk: Buffer) => {
      const text = chunk.toString();
      process.stdout.write(text);
      output += text;
      const url = /ws:\/\/127\.0\.0\.1:\d+\/[\w-]+/.exec(output)?.[0];
      if (url) endpoint?.(url);
      if (options.startAfter.test(output)) resolve();
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
  });
  try {
    const [url] = await Promise.all([listening, reached]);
    await sleep(options.settleMs);
    const cdp = await connect(url);
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 1000 });
    await cdp.send('Profiler.start');
    await sleep(options.durationMs);
    const { profile } = await cdp.send<{ profile: CpuProfile }>('Profiler.stop');
    writeFileSync(options.outFile, JSON.stringify(profile));
    console.log(`--- CPU profile (${options.durationMs} ms) written to ${options.outFile}; self time, top 25:`);
    for (const [name, ms] of selfTimes(profile).slice(0, 25)) console.log(`${ms.toFixed(0).padStart(7)} ms  ${name}`);
    await cdp.send('Debugger.enable');
    for (let i = 0; i < (options.stacks ?? 5); i++) {
      const paused = cdp.once<{ callFrames: CallFrame[] }>('Debugger.paused');
      await cdp.send('Debugger.pause');
      // A WebAssembly module's frames can run to hundreds and bury the JavaScript that called it: they are counted, and the JavaScript frames listed.
      const frames = (await paused).callFrames;
      const script = frames.filter((f) => !/^\$?func\d+$/.test(f.functionName) && !f.url.startsWith('wasm://'));
      console.log(`--- stack snapshot ${i + 1} (${frames.length - script.length} native/wasm frames):\n${script.slice(0, 25).map((f) => `  ${where(f)}`).join('\n')}`);
      await cdp.send('Debugger.resume');
      await sleep(500);
    }
    cdp.close();
  } finally {
    child.kill();
  }
}
