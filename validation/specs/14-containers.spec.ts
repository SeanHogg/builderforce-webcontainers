// Containers: real public images, run in the page by the launcher from the BUILT package. No Docker takes part.
import { expect, test, type Page } from '../lib/harness';
import { startLocalLauncher } from '../lib/localLauncher';

test.describe.configure({ mode: 'serial', timeout: 300_000 });

const cleanups: Array<() => Promise<void>> = [];
test.afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function open(page: Page, files: Record<string, string>) {
  const { launcher, close } = await startLocalLauncher({ files });
  cleanups.push(close);
  await page.goto(launcher.url);
  return launcher;
}
const preview = (page: Page) => page.frameLocator('iframe').first().locator('body');
const card = (page: Page, service: string) => page.locator('.bf-service', { has: page.locator(`[data-usage="${service}"]`) });

// Speaks RESP to the container over a plain socket: ?set= writes, and every answer reads the key back.
const REDIS_CLIENT = `const net = require('net');
require('http').createServer((req, res) => {
  res.setHeader('content-type', 'text/html');
  const value = new URL(req.url, 'http://x').searchParams.get('set');
  const socket = net.connect(6379, 'localhost');
  socket.on('error', (error) => { res.writeHead(500); res.end(String(error)); });
  let answer = '';
  socket.on('data', (data) => { answer += data; if (answer.includes('\\r\\nEND') || answer.includes('END\\r\\n')) { socket.end(); res.end('stored: ' + answer.replace(/\\s+/g, ' ')); } });
  if (value) socket.write('SET key ' + value + '\\r\\n');
  socket.write('GET key\\r\\nECHO END\\r\\n');
}).listen(3000);`;

test.describe('14 Containers', () => {
  test('nginx:alpine serves the preview, with its CPU and memory on its card', async ({ page }) => {
    await open(page, {
      'builderforce.json': JSON.stringify({
        version: 1, name: 'demo',
        services: { web: { runtime: 'container', port: 8080, role: 'frontend', readiness: { http: '/' }, container: { image: 'nginx:alpine', containerPort: 80, limits: { memoryMb: 192 } } } },
      }),
    });
    await expect(preview(page)).toContainText('Welcome to nginx!', { timeout: 120_000 });
    await expect(card(page, 'web')).toContainText('Image nginx:alpine');
    await expect(page.locator('[data-usage="web"]')).toHaveText(/CPU \d+%\s*Memory [\d.]+ MB \/ 192(\.0)? MB/, { timeout: 15_000 });
  });

  test('a Node service uses redis:alpine, whose volume survives a restart', async ({ page }) => {
    await open(page, {
      'server.js': REDIS_CLIENT,
      'builderforce.json': JSON.stringify({
        version: 1, name: 'demo',
        services: {
          cache: { runtime: 'container', port: 6379, container: { image: 'redis:alpine', volumes: { data: '/data' }, limits: { memoryMb: 192 } } },
          web: { runtime: 'node', command: 'node server.js', port: 3000, role: 'frontend', dependsOn: ['cache'], readiness: { http: '/' } },
        },
      }),
    });
    await expect(preview(page)).toContainText('stored:', { timeout: 120_000 });
    const ask = (query: string) => preview(page).evaluate(async (_body, path) => (await fetch(path)).text(), `/${query}`);
    // A Node service is measured too; a Worker cannot read its memory, and the card says so.
    await expect(page.locator('[data-usage="web"]')).toHaveText(/CPU \d+%\s*Memory not measured: /, { timeout: 15_000 });
    expect(await ask('?set=kept')).toContain('kept');
    await page.locator('[data-focus="cache:restart"]').click();
    await expect.poll(() => ask('').catch(() => ''), { timeout: 120_000, intervals: [2000] }).toContain('kept');
  });

  test('a Dockerfile builds and runs', async ({ page }) => {
    await open(page, {
      Dockerfile: 'FROM busybox:musl\nRUN mkdir /www && adduser -D web && chown web /www\nWORKDIR /www\nCOPY --chown=web index.html .\nUSER web\nRUN echo "built in the page by $(id -un)" >> index.html\nCMD ["httpd", "-f", "-p", "8080"]\n',
      'index.html': '<h1>from the project</h1>',
      'builderforce.json': JSON.stringify({ version: 1, name: 'demo', services: { web: { runtime: 'container', port: 8080, role: 'frontend', readiness: { http: '/' }, container: { build: { context: '.' }, limits: { memoryMb: 128 } } } } }),
    });
    await expect(preview(page)).toContainText('built in the page by web', { timeout: 120_000 });
    await expect(preview(page)).toContainText('from the project');
  });
});
