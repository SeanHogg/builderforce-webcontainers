# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: 01-preview.spec.ts >> 1 Preview >> Vite + React renders
- Location: validation\specs\01-preview.spec.ts:5:3

# Error details

```
Test timeout of 60000ms exceeded.
```

```
Error: expect(locator).toBeVisible() failed

Locator: locator('#preview').contentFrame().locator('#title').first()
Expected: visible
Error: element(s) not found

Call log:
  - Expect "toBeVisible" locator('#preview').contentFrame().locator('#title').first() with timeout 120000ms
  - waiting for locator('#preview').contentFrame().locator('#title').first()
  - Test timeout of 60000ms exceeded.

```

```yaml
- heading "validation host" [level=1]
- iframe
```

# Test source

```ts
  1   | // The one place specs get a driven runtime from: `test` (Playwright's, plus a `host` page and an `iso`
  2   | // page), `Runtime` (typed wrappers over window.bf in the harness page) and `skipWith` (a skip is always
  3   | // given its reason, which the report prints).
  4   | import { expect, test as base, type FrameLocator, type Page } from '@playwright/test';
  5   | 
  6   | export { expect };
  7   | export type { Page };
  8   | 
  9   | const port = () => process.env.BF_PORT ?? '';
  10  | export const origins = () => ({
  11  |   host: `https://localhost:${port()}`,
  12  |   iso: `https://iso.localhost:${port()}`,
  13  |   relay: `https://127.0.0.1:${port()}`,
  14  |   blocked: `https://blocked.localhost:${port()}`,
  15  |   pkg: `https://pkg.localhost:${port()}`,
  16  | });
  17  | 
  18  | /** Skip this case, saying why. Call as the first statement of the test. */
  19  | export function skipWith(t: typeof base, reason: string): never {
  20  |   t.skip(true, reason);
  21  |   throw new Error(reason); // unreachable: test.skip(true) ends the test
  22  | }
  23  | 
  24  | /** BFWC_VALIDATE_DEBUG=1: print the page's console, page errors and failed requests (frames and workers included). */
  25  | function debugLog(page: Page) {
  26  |   if (process.env.BFWC_VALIDATE_DEBUG !== '1') return;
  27  |   page.on('console', (m) => console.log(`[console.${m.type()}] ${m.text().slice(0, 400)}`));
  28  |   page.on('pageerror', (e) => console.log(`[pageerror] ${e.message.slice(0, 400)}`));
  29  |   page.on('requestfailed', (r) => console.log(`[requestfailed] ${r.url().slice(0, 200)} ${r.failure()?.errorText}`));
  30  |   page.on('response', (r) => r.status() >= 400 && console.log(`[http ${r.status()}] ${r.url().slice(0, 200)}`));
  31  | }
  32  | 
  33  | async function open(page: Page, url: string): Promise<Page> {
  34  |   debugLog(page);
  35  |   await page.goto(url);
  36  |   await page.waitForFunction(() => (window as unknown as { bfReady?: boolean }).bfReady === true, undefined, { timeout: 60_000 });
  37  |   return page;
  38  | }
  39  | 
  40  | export interface RunResult {
  41  |   code: number | null;
  42  |   out: string;
  43  |   timedOut: boolean;
  44  | }
  45  | 
  46  | /** A runtime booted in the harness page; every call is a page.evaluate over `window.bf`. */
  47  | export class Runtime {
  48  |   constructor(readonly page: Page, readonly name: string) {}
  49  | 
  50  |   boot(options: Record<string, unknown> = {}) {
  51  |     return this.page.evaluate(([name, opts]) => (window as any).bf.boot(name, opts), [this.name, options] as const) as Promise<{ url: string; supported: boolean; reason?: string; profile: Record<string, any> }>;
  52  |   }
  53  |   writeTree(files: Record<string, string>) {
  54  |     return this.page.evaluate(([name, tree]) => (window as any).bf.rts[name].writeTree(tree), [this.name, files] as const);
  55  |   }
  56  |   writeFile(path: string, content: string) {
  57  |     return this.page.evaluate(([name, p, c]) => (window as any).bf.rts[name].fs.writeFile(p, c), [this.name, path, content] as const);
  58  |   }
  59  |   async readFile(path: string): Promise<string | null> {
  60  |     return this.page.evaluate(([name, p]) => {
  61  |       const fs = (window as any).bf.rts[name].fs;
  62  |       return fs.exists?.(p) === false ? null : new TextDecoder().decode(fs.readFile(p));
  63  |     }, [this.name, path] as const);
  64  |   }
  65  |   show(path = '') {
  66  |     return this.page.evaluate(([name, p]) => (window as any).bf.show(name, p), [this.name, path] as const);
  67  |   }
  68  |   frame(): FrameLocator {
  69  |     return this.page.frameLocator('#preview');
  70  |   }
  71  |   /** The preview iframe's frame, for page.evaluate inside the preview. */
  72  |   async previewFrame() {
  73  |     const handle = await this.page.locator('#preview').elementHandle();
  74  |     const frame = await handle?.contentFrame();
  75  |     if (!frame) throw new Error('The preview iframe has no frame (was show() called?).');
  76  |     return frame;
  77  |   }
  78  |   /** Boot with `files`, show the preview and wait until `selector` is in it. */
  79  |   async mount(files: Record<string, string>, selector: string, options: Record<string, unknown> = {}) {
  80  |     const info = await this.boot({ ...options, files });
  81  |     expect(info.supported, `profile: ${info.reason}`).toBe(true);
  82  |     await this.show();
> 83  |     await expect(this.frame().locator(selector).first()).toBeVisible({ timeout: 120_000 });
      |                                                          ^ Error: expect(locator).toBeVisible() failed
  84  |     return info;
  85  |   }
  86  |   run(command: string, args: string[] = [], options: Record<string, unknown> = {}) {
  87  |     return this.page.evaluate(([name, c, a, o]) => (window as any).bf.run(name, c, a, o), [this.name, command, args, options] as const) as Promise<RunResult>;
  88  |   }
  89  |   start(command: string, args: string[] = [], options: Record<string, unknown> = {}) {
  90  |     return this.page.evaluate(([name, c, a, o]) => (window as any).bf.start(name, c, a, o), [this.name, command, args, options] as const) as Promise<number>;
  91  |   }
  92  |   output(pid: number) {
  93  |     return this.page.evaluate((p) => (window as any).bf.output(p) as string, pid);
  94  |   }
  95  |   kill(pid: number, signal?: string) {
  96  |     return this.page.evaluate(([p, s]) => (window as any).bf.kill(p, s), [pid, signal] as const);
  97  |   }
  98  |   waitFor(pid: number, timeoutMs = 120_000) {
  99  |     return this.page.evaluate(([p, t]) => (window as any).bf.waitFor(p, t), [pid, timeoutMs] as const) as Promise<RunResult>;
  100 |   }
  101 |   /** Poll a process's output until it matches (the spec's `expect` timeout bounds it). */
  102 |   async waitForOutput(pid: number, pattern: RegExp) {
  103 |     await expect.poll(() => this.output(pid), { timeout: 120_000, message: `output of pid ${pid} to match ${pattern}` }).toMatch(pattern);
  104 |   }
  105 |   request(port: number, req: Record<string, unknown>) {
  106 |     return this.page.evaluate(([name, p, r]) => (window as any).bf.request(name, p, r), [this.name, port, req] as const) as Promise<{ status: number; headers: Record<string, string>; body: string } | null>;
  107 |   }
  108 |   events(kind: 'console' | 'error' | 'csp'): Promise<any[]> {
  109 |     return this.page.evaluate(([name, k]) => (window as any).bf.events[`${name}:${k}`] ?? [], [this.name, kind] as const);
  110 |   }
  111 |   /** Evaluate against the runtime object itself (`rt`) and the harness (`bf`). The body must be a function source. */
  112 |   eval<T>(body: string, arg?: unknown): Promise<T> {
  113 |     return this.page.evaluate(([name, src, a]) => new Function('bf', 'rt', 'arg', `return (async () => { ${src} })()`)((window as any).bf, (window as any).bf.rts[name], a), [this.name, body, arg] as const) as Promise<T>;
  114 |   }
  115 | }
  116 | 
  117 | export const test = base.extend<{ host: Page; iso: Page; rt: Runtime }>({
  118 |   host: async ({ page }, use) => use(await open(page, `${origins().host}/`)),
  119 |   iso: async ({ page }, use) => use(await open(page, `${origins().iso}/`)),
  120 |   rt: async ({ host }, use) => use(new Runtime(host, 'rt')),
  121 | });
  122 | 
  123 | export interface Diagnostic {
  124 |   file: string;
  125 |   line: number;
  126 |   column: number;
  127 |   code: number;
  128 |   category: string;
  129 |   message: string;
  130 |   source?: string;
  131 |   rule?: string;
  132 | }
  133 | 
  134 | /** `createChecker(options).check(files)` in the harness page (the check Worker is served from the built dist). */
  135 | export function runCheck(page: Page, files: Record<string, string>, options: Record<string, unknown> = {}) {
  136 |   return page.evaluate(
  137 |     async ([tree, opts]) => {
  138 |       const bf = (window as any).bf;
  139 |       const checker = bf.check.createChecker({ workerUrl: '/dist/check/worker.js', ...opts });
  140 |       try {
  141 |         const result = await checker.check(tree);
  142 |         return { diagnostics: result.diagnostics as Diagnostic[], untypedPackages: result.untypedPackages as string[] | undefined };
  143 |       } finally {
  144 |         checker.dispose();
  145 |       }
  146 |     },
  147 |     [files, options] as const,
  148 |   );
  149 | }
  150 | 
  151 | export interface BuiltFile {
  152 |   path: string;
  153 |   text: string;
  154 | }
  155 | 
  156 | /** `runtime.build(options)` for the files of a runtime already booted with them: every output as text. */
  157 | export function buildSite(rt: Runtime, options: Record<string, unknown> = {}): Promise<BuiltFile[]> {
  158 |   return rt.eval<BuiltFile[]>(
  159 |     `const built = await rt.build(arg);
  160 |      return built.files.map((f) => ({ path: f.path, text: new TextDecoder().decode(f.data) }));`,
  161 |     options,
  162 |   );
  163 | }
  164 | 
  165 | /** Serve built output at https://built.invalid/ for this page's context, so a built site can be loaded and run. */
  166 | export async function serveBuilt(page: Page, files: BuiltFile[]) {
  167 |   await page.route('https://built.invalid/**', async (route) => {
  168 |     const path = new URL(route.request().url()).pathname.replace(/^\//, '') || 'index.html';
  169 |     const file = files.find((f) => f.path === path);
  170 |     if (!file) return route.fulfill({ status: 404, body: 'not found' });
  171 |     const type = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'text/javascript' : 'application/octet-stream';
  172 |     return route.fulfill({ status: 200, contentType: type, body: file.text });
  173 |   });
  174 | }
  175 | 
  176 | /** Fail with the process output when a command did not exit 0. */
  177 | export function expectOk(result: RunResult, what: string) {
  178 |   expect(result.timedOut, `${what} timed out:\n${result.out}`).toBe(false);
  179 |   expect(result.code, `${what} exited ${result.code}:\n${result.out}`).toBe(0);
  180 | }
  181 | 
```