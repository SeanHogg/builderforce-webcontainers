import { expect, origins, test } from '../lib/harness';
import { staticSite } from '../fixtures/projects';

test.describe.configure({ mode: 'parallel' });

test.describe('9 Security Shield', () => {
  test('the preview CSP blocks an unlisted origin and reports it through onCspViolation', async ({ rt, request }) => {
    const blocked = origins().blocked;
    await rt.mount(
      { ...staticSite(), 'index.html': `<!doctype html><html><body><h1 id="static">csp</h1><img id="pixel" src="${blocked}/pixel.gif"><script>fetch("${blocked}/beacon").catch(() => {});</script></body></html>` },
      '#static',
    );
    await expect.poll(async () => (await rt.events('csp')).map((v) => `${v.directive}@${v.blockedOrigin}`), { timeout: 60_000 }).toEqual(expect.arrayContaining([`img-src@${blocked}`]));
    const violations = await rt.events('csp');
    expect(violations.find((v) => v.directive === 'img-src')).toMatchObject({ blockedOrigin: blocked, disposition: 'enforce' });
    expect(violations.find((v) => v.directive === 'connect-src')).toMatchObject({ blockedOrigin: blocked });
    // The browser never sent either request: the third party saw nothing.
    const hits: string[] = await (await request.get(`${blocked}/__hits`)).json();
    expect(hits.filter((p) => p === '/pixel.gif' || p === '/beacon')).toEqual([]);
    expect(await rt.frame().locator('#pixel').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(0);
  });

  test('a same-origin preview is refused with PreviewShieldError (ingress.same_origin_refused)', async ({ host }) => {
    const outcome = await host.evaluate(async () => {
      const bf = (window as any).bf;
      try {
        await bf.web.startPreviewRuntime({ id: 'same', serviceWorkerUrl: '/__bfwc/sw.js' });
        return { threw: false };
      } catch (error: any) {
        return { threw: true, name: error.name, reason: error.reason, code: error.code };
      }
    });
    expect(outcome).toEqual({ threw: true, name: 'PreviewShieldError', reason: 'ingress.same_origin_refused', code: 'EBFWC_SHIELD' });
  });

  test('previewOrigin gives each application its own origin; without one an application is refused', async ({ rt, host }) => {
    await rt.boot({ previewOrigin: 'per-app', files: { 'package.json': '{}' } });
    const urls = await rt.eval<string[]>(`
      const spec = (name, port) => ({ projectId: 'p', name, services: [{ id: 'web', type: 'application', runtime: 'node', role: 'frontend', root: '/', command: 'node', args: [name + '.js'], port }] });
      rt.fs.writeFile('/one.js', "require('http').createServer((q, s) => s.end('one')).listen(4001)");
      rt.fs.writeFile('/two.js', "require('http').createServer((q, s) => s.end('two')).listen(4002)");
      const out = [];
      for (const [name, port] of [['one', 4001], ['two', 4002]]) {
        const a = bf.app.startApplicationRuntime(spec(name, port), { runtime: rt, providers: [bf.app.createNodeProvider(rt)] });
        await a.start();
        out.push(a.getUrl('web'));
      }
      return out;`);
    const hosts = urls.map((url) => new URL(url).host);
    expect(hosts[0]).toMatch(/^[0-9a-f]{32}\.localhost:\d+$/);
    expect(hosts[1]).toMatch(/^[0-9a-f]{32}\.localhost:\d+$/);
    expect(hosts[0]).not.toBe(hosts[1]);

    // No previewOrigin: refused before anything runs.
    const bare = await host.evaluate(async () => {
      const bf = (window as any).bf;
      const rt = await bf.web.startPreviewRuntime({ id: 'bare', relayUrl: bf.cfg.relayUrl, node: { workerUrl: `${location.origin}/__bfwc/process-worker.js` } });
      rt.fs.writeFile('/x.js', "require('http').createServer((q, s) => s.end('x')).listen(4003)");
      const a = bf.app.startApplicationRuntime(
        { projectId: 'bare', services: [{ id: 'web', type: 'application', runtime: 'node', root: '/', command: 'node', args: ['x.js'], port: 4003 }] },
        { runtime: rt, providers: [bf.app.createNodeProvider(rt)] },
      );
      try {
        await a.start();
        return { threw: false };
      } catch (error: any) {
        return { threw: true, text: `${error.name}: ${error.message} ${JSON.stringify(error.failures ?? error.errors ?? '')}` };
      }
    });
    expect(bare.threw).toBe(true);
    expect(bare.text).toMatch(/app_origin_required|own preview origin|PreviewShieldError/);
  });

  test('a request body over 32 MiB gets a 413; one under it reaches the server', async ({ rt }) => {
    await rt.boot({
      files: {
        'package.json': '{}',
        'server.js': `require('http').createServer((q, s) => { if (q.method === 'POST') { let n = 0; q.on('data', (c) => (n += c.length)); q.on('end', () => s.end('got ' + n)); return; } s.setHeader('content-type', 'text/html'); s.end('<p id="p">up</p>'); }).listen(3000);`,
      },
    });
    await rt.start('node', ['server.js']);
    await rt.showUrl(await rt.serverUrl(3000));
    await expect(rt.frame().locator('#p')).toHaveText('up');
    const frame = await rt.previewFrame();
    const status = (mib: number) => frame.evaluate(async (size) => (await fetch('/upload', { method: 'POST', body: new Uint8Array(size * 1024 * 1024) })).status, mib);
    expect(await status(1)).toBe(200);
    expect(await status(33)).toBe(413);
  });

  test('the service worker of the shipped sw.js headers can still load a package CDN module', async ({ rt }) => {
    // Faithful relay origin: sw.js served with exactly the package's own CSP (previewHeaders.serviceWorkerCsp).
    await rt.boot({ strictRelay: true, files: { 'package.json': '{}', 'index.html': '<!doctype html><div id="r"></div><script type="module">import React from "https://esm.sh/react@18.3.1"; document.getElementById("r").textContent = "react " + React.version;</script>' } });
    await rt.show();
    await expect(rt.frame().locator('#r')).toHaveText('react 18.3.1', { timeout: 60_000 });
  });
});
