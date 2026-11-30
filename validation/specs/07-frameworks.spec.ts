import { expect, expectOk, Runtime, test } from '../lib/harness';
import { nextApp, nuxtApp, svelteKit } from '../fixtures/projects';

/** `npm install`, `npm run dev`, then poll the dev server until `path` answers 200 with `marker`; returns seconds from dev start. */
async function firstPage(rt: Runtime, files: Record<string, string>, bootOptions: Record<string, unknown>, port: number, marker: string) {
  await rt.boot({ files, ...bootOptions });
  const install = await rt.run('npm', ['install'], { timeoutMs: 600_000 });
  expectOk(install, 'npm install');
  const started = Date.now();
  const dev = await rt.start('npm', ['run', 'dev']);
  let last = '';
  await expect
    .poll(
      async () => {
        const response = await rt.request(port, { url: '/' }).catch(() => null);
        last = response ? `${response.status} ${response.body.slice(0, 200)}` : `no server; output: ${(await rt.output(dev)).slice(-400)}`;
        return response?.status === 200 && response.body.includes(marker);
      },
      { timeout: 540_000, intervals: [1000, 2000, 3000], message: () => `the first page of the dev server (last: ${last})` },
    )
    .toBe(true);
  return { seconds: (Date.now() - started) / 1000, dev };
}

test.describe('7 Frameworks', () => {
  test.describe.configure({ timeout: 900_000 });

  for (const warm of [true, false]) {
    test(`next dev serves its first page (warm spare ${warm ? 'on' : 'off'})`, async ({ rt }, info) => {
      const { seconds } = await firstPage(rt, nextApp(), { node: { warmWorker: warm } }, 3000, 'Hello from next');
      info.annotations.push({ type: 'note', description: `first page in ${seconds.toFixed(1)}s (warmWorker ${warm})` });
      expect(seconds).toBeGreaterThan(0);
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
