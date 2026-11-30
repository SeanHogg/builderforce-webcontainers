// The one place specs get a driven runtime from: `test` (Playwright's, plus a `host` page and an `iso`
// page), `Runtime` (typed wrappers over window.bf in the harness page) and `skipWith` (a skip is always
// given its reason, which the report prints).
import { expect, test as base, type FrameLocator, type Page } from '@playwright/test';

export { expect };
export type { Page };

const port = () => process.env.BF_PORT ?? '';
export const origins = () => ({
  host: `https://localhost:${port()}`,
  iso: `https://iso.localhost:${port()}`,
  relay: `https://127.0.0.1:${port()}`,
  blocked: `https://blocked.localhost:${port()}`,
  pkg: `https://pkg.localhost:${port()}`,
});

/** Skip this case, saying why. Call as the first statement of the test. */
export function skipWith(t: typeof base, reason: string): never {
  t.skip(true, reason);
  throw new Error(reason); // unreachable: test.skip(true) ends the test
}

/** BFWC_VALIDATE_DEBUG=1: print the page's console, page errors and failed requests (frames and workers included). */
function debugLog(page: Page) {
  if (process.env.BFWC_VALIDATE_DEBUG !== '1') return;
  page.on('console', (m) => console.log(`[console.${m.type()}] ${m.text().slice(0, 400)}`));
  page.on('pageerror', (e) => console.log(`[pageerror] ${e.message.slice(0, 400)}`));
  page.on('requestfailed', (r) => console.log(`[requestfailed] ${r.url().slice(0, 200)} ${r.failure()?.errorText}`));
  page.on('response', (r) => r.status() >= 400 && console.log(`[http ${r.status()}] ${r.url().slice(0, 200)}`));
}

async function open(page: Page, url: string): Promise<Page> {
  debugLog(page);
  await page.goto(url);
  await page.waitForFunction(() => (window as unknown as { bfReady?: boolean }).bfReady === true, undefined, { timeout: 60_000 });
  return page;
}

/** The request paths a harness 'third party' origin (blocked / pkg) has received, asked from the page (Node cannot resolve *.localhost). */
export function hitsOf(page: Page, origin: string): Promise<string[]> {
  return page.evaluate(async (o) => (await fetch(o + '/__hits')).json(), origin);
}

export interface RunResult {
  code: number | null;
  out: string;
  timedOut: boolean;
}

/** A runtime booted in the harness page; every call is a page.evaluate over `window.bf`. */
export class Runtime {
  constructor(readonly page: Page, readonly name: string) {}

  boot(options: Record<string, unknown> = {}) {
    return this.page.evaluate(([name, opts]) => (window as any).bf.boot(name, opts), [this.name, options] as const) as Promise<{ url: string; supported: boolean; reason?: string; profile: Record<string, any> }>;
  }
  writeTree(files: Record<string, string>) {
    return this.page.evaluate(([name, tree]) => (window as any).bf.rts[name].writeTree(tree), [this.name, files] as const);
  }
  writeFile(path: string, content: string) {
    return this.page.evaluate(([name, p, c]) => (window as any).bf.rts[name].fs.writeFile(p, c), [this.name, path, content] as const);
  }
  async readFile(path: string): Promise<string | null> {
    return this.page.evaluate(([name, p]) => {
      const fs = (window as any).bf.rts[name].fs;
      return fs.isFile(p) ? (fs.readText(p) ?? null) : null;
    }, [this.name, path] as const);
  }
  show(path = '') {
    return this.page.evaluate(([name, p]) => (window as any).bf.show(name, p), [this.name, path] as const);
  }
  showUrl(url: string) {
    return this.page.evaluate((u) => (window as any).bf.showUrl(u), url);
  }
  /** The preview URL of the virtual server listening on `port` (waits until it listens). */
  async serverUrl(port: number): Promise<string> {
    await expect.poll(async () => (await this.events('server')).some((s) => s.port === port), { timeout: 120_000, message: `a server to listen on ${port}` }).toBe(true);
    return (await this.events('server')).find((s) => s.port === port).url;
  }
  frame(): FrameLocator {
    return this.page.frameLocator('#preview');
  }
  /** The preview iframe's frame, for page.evaluate inside the preview. */
  async previewFrame() {
    const handle = await this.page.locator('#preview').elementHandle();
    const frame = await handle?.contentFrame();
    if (!frame) throw new Error('The preview iframe has no frame (was show() called?).');
    return frame;
  }
  /** Boot with `files`, show the preview and wait until `selector` is in it. */
  async mount(files: Record<string, string>, selector: string, options: Record<string, unknown> = {}) {
    const info = await this.boot({ ...options, files });
    expect(info.supported, `profile: ${info.reason}`).toBe(true);
    await this.show();
    await expect(this.frame().locator(selector).first()).toBeVisible({ timeout: 120_000 });
    return info;
  }
  run(command: string, args: string[] = [], options: Record<string, unknown> = {}) {
    return this.page.evaluate(([name, c, a, o]) => (window as any).bf.run(name, c, a, o), [this.name, command, args, options] as const) as Promise<RunResult>;
  }
  start(command: string, args: string[] = [], options: Record<string, unknown> = {}) {
    return this.page.evaluate(([name, c, a, o]) => (window as any).bf.start(name, c, a, o), [this.name, command, args, options] as const) as Promise<number>;
  }
  output(pid: number) {
    return this.page.evaluate((p) => (window as any).bf.output(p) as string, pid);
  }
  kill(pid: number, signal?: string) {
    return this.page.evaluate(([p, s]) => (window as any).bf.kill(p, s), [pid, signal] as const);
  }
  waitFor(pid: number, timeoutMs = 120_000) {
    return this.page.evaluate(([p, t]) => (window as any).bf.waitFor(p, t), [pid, timeoutMs] as const) as Promise<RunResult>;
  }
  /** Poll a process's output until it matches (the spec's `expect` timeout bounds it). */
  async waitForOutput(pid: number, pattern: RegExp) {
    await expect.poll(() => this.output(pid), { timeout: 120_000, message: `output of pid ${pid} to match ${pattern}` }).toMatch(pattern);
  }
  request(port: number, req: Record<string, unknown>) {
    return this.page.evaluate(([name, p, r]) => (window as any).bf.request(name, p, r), [this.name, port, req] as const) as Promise<{ status: number; headers: Record<string, string>; body: string } | null>;
  }
  events(kind: 'console' | 'error' | 'csp' | 'server' | 'app' | 'apperror'): Promise<any[]> {
    return this.page.evaluate(([name, k]) => (window as any).bf.events[`${name}:${k}`] ?? [], [this.name, kind] as const);
  }
  /** Create the application over this runtime (every provider) and start it; resolves with the outcome, never throws. */
  startApp(spec: Record<string, unknown>, php: Record<string, unknown> = {}) {
    return this.page.evaluate(
      async ([name, s, p]) => {
        const bf = (window as any).bf;
        const application = bf.createApp(name, s, p);
        try {
          await application.start();
          return { ok: true as const, error: undefined as string | undefined };
        } catch (error: any) {
          return { ok: false as const, error: `${error?.name}: ${error?.message}` };
        }
      },
      [this.name, spec, php] as const,
    );
  }
  writeBinary(path: string, base64: string) {
    return this.page.evaluate(([name, p, b]) => (window as any).bf.rts[name].fs.writeFile(p, Uint8Array.from(atob(b), (c) => c.charCodeAt(0))), [this.name, path, base64] as const);
  }
  /** Evaluate against the runtime object (`rt`), its application when started (`app`) and the harness (`bf`). The body must be a function source. */
  eval<T>(body: string, arg?: unknown): Promise<T> {
    return this.page.evaluate(([name, src, a]) => new Function('bf', 'rt', 'arg', 'app', `return (async () => { ${src} })()`)((window as any).bf, (window as any).bf.rts[name], a, (window as any).bf.apps[name]), [this.name, body, arg] as const) as Promise<T>;
  }
}

export const test = base.extend<{ host: Page; iso: Page; rt: Runtime }>({
  host: async ({ page }, use) => use(await open(page, `${origins().host}/`)),
  iso: async ({ page }, use) => use(await open(page, `${origins().iso}/`)),
  rt: async ({ host }, use) => use(new Runtime(host, 'rt')),
});

export interface Diagnostic {
  file: string;
  line: number;
  column: number;
  code: number;
  category: string;
  message: string;
  source?: string;
  rule?: string;
}

/** `createChecker(options).check(files)` in the harness page (the check Worker is served from the built dist). */
export function runCheck(page: Page, files: Record<string, string>, options: Record<string, unknown> = {}) {
  return page.evaluate(
    async ([tree, opts]) => {
      const bf = (window as any).bf;
      const checker = bf.check.createChecker({ workerUrl: '/dist/check/worker.js', ...opts });
      try {
        const result = await checker.check(tree);
        return { diagnostics: result.diagnostics as Diagnostic[], untypedPackages: result.untypedPackages as string[] | undefined };
      } finally {
        checker.dispose();
      }
    },
    [files, options] as const,
  );
}

export interface BuiltFile {
  path: string;
  text: string;
}

/** `runtime.build(options)` for the files of a runtime already booted with them: every output as text. */
export function buildSite(rt: Runtime, options: Record<string, unknown> = {}): Promise<BuiltFile[]> {
  return rt.eval<BuiltFile[]>(
    `const built = await rt.build(arg);
     return built.files.map((f) => ({ path: f.path, text: new TextDecoder().decode(f.data) }));`,
    options,
  );
}

/** Serve built output at https://built.invalid/ for this page's context, so a built site can be loaded and run. */
export async function serveBuilt(page: Page, files: BuiltFile[]) {
  await page.route('https://built.invalid/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
    const file = files.find((f) => f.path === path);
    if (!file) return route.fulfill({ status: 404, body: 'not found' });
    const type = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript' : 'application/octet-stream';
    return route.fulfill({ status: 200, contentType: type, body: file.text });
  });
}

/** Fail with the process output when a command did not exit 0. */
export function expectOk(result: RunResult, what: string) {
  expect(result.timedOut, `${what} timed out:\n${result.out}`).toBe(false);
  expect(result.code, `${what} exited ${result.code}:\n${result.out}`).toBe(0);
}
