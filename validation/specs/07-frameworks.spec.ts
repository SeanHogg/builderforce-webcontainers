import { expect, expectOk, Runtime, test } from '../lib/harness';
import { nextApp, nuxtApp, realViteReact, svelteKit } from '../fixtures/projects';

/** `npm install`, `npm run dev`, then poll the dev server until `path` answers 200 with `marker`; returns seconds from dev start. */
async function firstPage(rt: Runtime, files: Record<string, string>, bootOptions: Record<string, unknown>, port: number, marker: string) {
  await rt.boot({ files, ...bootOptions });
  const install = await rt.run('npm', ['install'], { timeoutMs: 600_000 });
  expectOk(install, 'npm install');
  const started = Date.now();
  const dev = await rt.start('npm', ['run', 'dev']);
  let last = '';
  const deadline = Date.now() + 540_000;
  for (;;) {
    // As a browser navigation asks (Vite 4's SPA fallback serves index.html only to an HTML Accept).
    const response = await rt.request(port, { url: '/', headers: { accept: 'text/html' } }).catch(() => null);
    last = response ? `${response.status} ${response.body.slice(0, 200)}` : 'no server';
    if (response?.status === 200 && response.body.includes(marker)) break;
    const exited = await rt.page.evaluate((pid) => (window as any).bf.done(pid) as boolean, dev);
    if (exited && !response) throw new Error(`the dev server exited before serving a page; process output: ${(await rt.output(dev)).slice(0, 1500)}`);
    if (Date.now() > deadline) throw new Error(`no first page from the dev server in 540s (last answer: ${last}); process output tail: ${(await rt.output(dev)).slice(-1500)}`);
    await rt.page.waitForTimeout(2000);
  }
  return { seconds: (Date.now() - started) / 1000, dev };
}

test.describe('7 Frameworks', () => {
  test.describe.configure({ timeout: 900_000 });

  for (const warm of [true, false]) {
    test(`next dev (Next 14) serves its first page (warm spare ${warm ? 'on' : 'off'})`, async ({ rt }, info) => {
      const { seconds } = await firstPage(rt, nextApp(), { node: { warmWorker: warm } }, 3000, 'Hello from next');
      info.annotations.push({ type: 'note', description: `first page in ${seconds.toFixed(1)}s (warmWorker ${warm})` });
      expect(seconds).toBeGreaterThan(0);
    });
  }

  test('next dev (Next 15) serves its first page', async ({ rt }, info) => {
    const { seconds } = await firstPage(rt, nextApp(15), {}, 3000, 'Hello from next');
    info.annotations.push({ type: 'note', description: `Next 15.1.3: first page in ${seconds.toFixed(1)}s` });
  });

  // Regression: Vite 4 loads its bundled vite.config.js.timestamp-….mjs with `new Function('file', 'return import(file)')`;
  // that import() went to the browser ("Not allowed to load local resource: file:///…") and Vite exited at startup.
  for (const [vite, pluginReact] of [['4.5.14', '4.3.4'], ['5.4.11', '4.3.4']] as const) {
    test(`real Vite ${vite} loads vite.config.js and serves the app`, async ({ rt }) => {
      const { dev } = await firstPage(rt, realViteReact(vite, pluginReact), {}, 5173, '/src/main.jsx');
      expect(await rt.output(dev)).toContain(`VITE v${vite}`);
      // The config ran: @vitejs/plugin-react's preamble is in the page, and Vite (not the built-in dev server) transformed the entry.
      const page = await rt.request(5173, { url: '/', headers: { accept: 'text/html' } });
      expect(page?.body).toContain('/@react-refresh');
      const entry = await rt.request(5173, { url: '/src/main.jsx' });
      expect(entry?.status).toBe(200);
      expect(entry?.body).toContain('/node_modules/.vite/deps/react-dom_client.js');
    });
  }

  test('SvelteKit via vite dev serves its first page', async ({ rt }, info) => {
    const { seconds } = await firstPage(rt, svelteKit(), {}, 5173, 'Hello from kit');
    info.annotations.push({ type: 'note', description: `first page in ${seconds.toFixed(1)}s` });
  });

  test('Nuxt on the isolated host serves its first page', async ({ iso }, info) => {
    const rt = new Runtime(iso, 'rt');
    const declined = await iso.evaluate(() => (window as any).bf.app.NODE_DECLINED_COMMANDS?.nuxt as string | undefined);
    test.skip(declined !== undefined, `Nuxt support is not in this build yet: the node provider still declines \`nuxt\` (${declined?.slice(0, 160)})`);
    const { seconds } = await firstPage(rt, nuxtApp(), {}, 3000, 'Hello from nuxt');
    info.annotations.push({ type: 'note', description: `first page in ${seconds.toFixed(1)}s` });
  });
});
