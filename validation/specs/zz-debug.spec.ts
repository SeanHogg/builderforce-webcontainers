import { test } from '../lib/harness';
import { viteReact } from '../fixtures/projects';

test.describe('zz debug', () => {
  test('probe preview headers', async ({ rt, host }) => {
    host.on('response', async (r) => {
      if (r.request().resourceType() === 'document' || /sw\.js|relay/.test(r.url())) console.log('[resp]', r.status(), r.url(), JSON.stringify(await r.allHeaders().catch(() => ({}))).slice(0, 900));
    });
    await rt.boot({ files: viteReact() });
    await rt.show();
    await host.waitForTimeout(8000);
    const f = await rt.previewFrame();
    console.log('[frame]', f.url(), (await f.content()).slice(0, 600));
    console.log('[csp events]', JSON.stringify(await rt.events('csp')), JSON.stringify(await rt.events('error')));
  });
});
