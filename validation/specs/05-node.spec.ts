import { expect, expectOk, Runtime, test } from '../lib/harness';

test.describe.configure({ mode: 'parallel' });

const pkg = (deps: Record<string, string> = {}) => JSON.stringify({ name: 'n', version: '1.0.0', dependencies: deps });

test.describe('5 Node', () => {
  test('an http server is reachable through the preview', async ({ rt }) => {
    await rt.boot({
      files: {
        'package.json': pkg(),
        'server.js': `require('http').createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end('<h1 id="hi">node-ok ' + q.url + '</h1>'); }).listen(3000);`,
      },
    });
    await rt.start('node', ['server.js']);
    await rt.showUrl(`${await rt.serverUrl(3000)}hello?x=1`);
    await expect(rt.frame().locator('#hi')).toHaveText('node-ok /hello?x=1');
    const direct = await rt.request(3000, { url: '/direct' });
    expect(direct).toMatchObject({ status: 200 });
    expect(direct!.body).toContain('node-ok /direct');
  });

  test('streaming: server-sent events arrive live, not at the end', async ({ rt }) => {
    await rt.boot({
      files: {
        'package.json': pkg(),
        'server.js': `
          require('http').createServer((q, s) => {
            if (q.url === '/events') {
              s.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
              let n = 0;
              const t = setInterval(() => { s.write('data: tick ' + (++n) + '\\n\\n'); if (n === 6) { clearInterval(t); s.end(); } }, 500);
              return;
            }
            s.setHeader('content-type', 'text/html');
            s.end('<p id="p">sse</p><script>window.log = []; const es = new EventSource("/events"); es.onmessage = (e) => window.log.push([performance.now(), e.data]); es.onerror = () => es.close();</script>');
          }).listen(3000);`,
      },
    });
    await rt.start('node', ['server.js']);
    await rt.showUrl(await rt.serverUrl(3000));
    const frame = await rt.previewFrame();
    await expect.poll(() => frame.evaluate(() => (window as any).log?.length ?? 0), { timeout: 60_000 }).toBeGreaterThanOrEqual(1);
    const early = await frame.evaluate(() => (window as any).log.length);
    expect(early, 'the first events were delivered while the response is still open').toBeLessThan(6);
    await expect.poll(() => frame.evaluate(() => (window as any).log.length), { timeout: 60_000 }).toBe(6);
    const times: number[] = await frame.evaluate(() => (window as any).log.map((entry: [number, string]) => entry[0]));
    expect(times[5]! - times[0]!, 'chunks are spread over the stream, not delivered together').toBeGreaterThan(1500);
  });

  test('a WebSocket server (ws) answers a Node ws client and the global WebSocket client', async ({ rt }) => {
    await rt.boot({
      files: {
        'package.json': pkg({ ws: '8.18.0' }),
        'server.js': `
          const http = require('http'); const { WebSocketServer } = require('ws');
          const server = http.createServer((q, s) => s.end('ws host'));
          const wss = new WebSocketServer({ server });
          wss.on('connection', (socket) => socket.on('message', (m) => socket.send('echo:' + m)));
          server.listen(3000, () => console.log('SERVER READY'));`,
        'client-ws.js': `
          const WebSocket = require('ws'); const c = new WebSocket('ws://localhost:3000');
          c.on('open', () => c.send('one')); c.on('message', (m) => { console.log('WS-CLIENT GOT ' + m); c.close(); });
          c.on('error', (e) => { console.log('WS-CLIENT ERROR ' + e.message); process.exit(1); });`,
        'client-global.js': `
          const c = new WebSocket('ws://localhost:3000');
          c.onopen = () => c.send('two'); c.onmessage = (e) => { console.log('GLOBAL-CLIENT GOT ' + e.data); c.close(); };
          c.onerror = (e) => { console.log('GLOBAL-CLIENT ERROR ' + (e.message ?? e.type)); process.exit(1); };`,
      },
    });
    expectOk(await rt.run('npm', ['install']), 'npm install ws');
    const server = await rt.start('node', ['server.js']);
    await rt.waitForOutput(server, /SERVER READY/);
    const viaWs = await rt.run('node', ['client-ws.js'], { timeoutMs: 60_000 });
    expect(viaWs.out).toContain('WS-CLIENT GOT echo:one');
    const viaGlobal = await rt.run('node', ['client-global.js'], { timeoutMs: 60_000 });
    expect(viaGlobal.out).toContain('GLOBAL-CLIENT GOT echo:two');
  });

  test('cookies: Set-Cookie is kept in the per-port jar and sent back', async ({ rt }) => {
    await rt.boot({
      files: {
        'package.json': pkg(),
        'server.js': `
          require('http').createServer((q, s) => {
            if (q.url === '/login') { s.setHeader('set-cookie', ['sid=abc123; Path=/', 'theme=dark; Path=/; Max-Age=3600']); return s.end('logged in'); }
            if (q.url === '/whoami') return s.end('cookie=' + (q.headers.cookie || ''));
            s.setHeader('content-type', 'text/html');
            s.end('<p id="out">pending</p><script>fetch("/login").then(() => fetch("/whoami")).then((r) => r.text()).then((t) => { document.getElementById("out").textContent = t + "|" + document.cookie; });</script>');
          }).listen(3000);`,
      },
    });
    await rt.start('node', ['server.js']);
    await rt.showUrl(await rt.serverUrl(3000));
    await expect(rt.frame().locator('#out')).toHaveText(/cookie=.*sid=abc123.*theme=dark.*\|.*sid=abc123/);
    const jar = await rt.eval<{ name: string; value: string }[]>('return rt.cookies.jar(3000).list().map((c) => ({ name: c.name, value: c.value }))');
    expect(jar).toEqual(expect.arrayContaining([{ name: 'sid', value: 'abc123' }, { name: 'theme', value: 'dark' }]));
  });

  test('child_process.fork and worker_threads exchange messages', async ({ rt }) => {
    await rt.boot({
      files: {
        'package.json': pkg(),
        'main.js': `
          const { fork } = require('child_process'); const { Worker } = require('worker_threads');
          const child = fork(__dirname + '/child.js');
          child.on('message', (m) => { console.log('FORK GOT ' + JSON.stringify(m)); child.disconnect(); });
          child.send({ n: 21 });
          const w = new Worker(__dirname + '/worker.js', { workerData: { base: 100 } });
          w.on('message', (m) => console.log('WORKER GOT ' + m));
          w.on('exit', (code) => console.log('WORKER EXIT ' + code));`,
        'child.js': `process.on('message', (m) => process.send({ doubled: m.n * 2, pid: typeof process.pid }));`,
        'worker.js': `const { parentPort, workerData } = require('worker_threads'); parentPort.postMessage(workerData.base + 1);`,
      },
    });
    const result = await rt.run('node', ['main.js'], { timeoutMs: 60_000 });
    expect(result.out).toContain('FORK GOT {"doubled":42,"pid":"number"}');
    expect(result.out).toContain('WORKER GOT 101');
    expect(result.out).toContain('WORKER EXIT 0');
  });

  test('execSync works on the cross-origin-isolated host', async ({ iso }) => {
    const rt = new Runtime(iso, 'rt');
    expect(await iso.evaluate(() => (window as any).bf.isolated())).toEqual({ crossOriginIsolated: true, sab: true });
    await rt.boot({ files: { 'package.json': pkg(), 'sync.js': `const { execSync } = require('child_process'); console.log('SYNC=' + execSync('echo from-child').toString().trim());` } });
    const result = await rt.run('node', ['sync.js'], { timeoutMs: 60_000 });
    expect(result.out).toContain('SYNC=from-child');
  });

  test('execSync throws SyncChildUnavailableError on the non-isolated host', async ({ rt, host }) => {
    expect(await host.evaluate(() => (window as any).bf.isolated())).toEqual({ crossOriginIsolated: false, sab: false });
    await rt.boot({ files: { 'package.json': pkg(), 'sync.js': `try { require('child_process').execSync('echo x'); console.log('NO-THROW'); } catch (e) { console.log(['THROWN', e.name, e.code, e.requires].join('|')); }` } });
    const result = await rt.run('node', ['sync.js'], { timeoutMs: 60_000 });
    expect(result.out).toMatch(/THROWN\|SyncChildUnavailableError\|ERR_FEATURE_UNAVAILABLE_ON_PLATFORM\|cross-origin-isolation/);
  });

  test('node:wasi runs a preview1 module and reports its proc_exit code', async ({ rt }) => {
    // The module of packages/core/tests/node/builtins.test.ts: imports sock_accept and proc_exit; _start calls proc_exit(3).
    const bytes = [
      0, 97, 115, 109, 1, 0, 0, 0, 1, 15, 3, 96, 3, 127, 127, 127, 1, 127, 96, 1, 127, 0, 96, 0, 0, 2, 73, 2, 22, ...Buffer.from('wasi_snapshot_preview1'), 11, ...Buffer.from('sock_accept'), 0, 0, 22,
      ...Buffer.from('wasi_snapshot_preview1'), 9, ...Buffer.from('proc_exit'), 0, 1, 3, 2, 1, 2, 5, 3, 1, 0, 1, 7, 19, 2, 6, ...Buffer.from('memory'), 2, 0, 6, ...Buffer.from('_start'), 0, 2, 10, 17, 1, 15, 0, 65, 0,
      65, 0, 65, 0, 16, 0, 26, 65, 3, 16, 1, 11,
    ];
    await rt.boot({
      files: {
        'package.json': pkg(),
        'wasi.js': `const { WASI } = require('node:wasi'); const wasm = new Uint8Array([${bytes.join(',')}]);
          const guest = new WASI({ version: 'preview1' });
          console.log('WASI EXIT ' + guest.start(new WebAssembly.Instance(new WebAssembly.Module(wasm), guest.getImportObject())));`,
      },
    });
    const result = await rt.run('node', ['wasi.js'], { timeoutMs: 60_000 });
    expect(result.out).toContain('WASI EXIT 3');
  });

  test('ESM live bindings survive an import cycle', async ({ rt }) => {
    await rt.boot({
      files: {
        'package.json': JSON.stringify({ name: 'esm', type: 'module' }),
        'a.mjs': `import { b, bump } from './b.mjs'; export let count = 1; export function inc() { count++; } console.log('A sees b=' + b); bump(); export { b };`,
        'b.mjs': `import { count, inc } from './a.mjs'; export let b = 'b-ready'; export function bump() { inc(); console.log('B sees count=' + count); }`,
        'main.mjs': `import { count, inc } from './a.mjs'; console.log('MAIN count=' + count); inc(); console.log('MAIN after inc=' + count);`,
      },
    });
    const result = await rt.run('node', ['main.mjs'], { timeoutMs: 60_000 });
    expect(result.out).toContain('MAIN count=2'); // bump() ran inside the cycle and the importer sees the live value
    expect(result.out).toContain('MAIN after inc=3');
  });

  test('kill stops a busy loop', async ({ rt }) => {
    await rt.boot({ files: { 'package.json': pkg(), 'spin.js': `console.log('SPINNING'); for (;;) {}` } });
    const pid = await rt.start('node', ['spin.js']);
    await rt.waitForOutput(pid, /SPINNING/);
    await rt.kill(pid, 'SIGKILL');
    const done = await rt.waitFor(pid, 30_000);
    expect(done.timedOut).toBe(false);
    expect(done.code).toBe(137); // 128 + SIGKILL(9)
    expect(await rt.eval<number>('return rt.listProcesses().filter((p) => p.pid === arg).length', pid)).toBe(0);
  });
});
