import { expect, expectOk, Runtime, test } from '../lib/harness';

test.describe.configure({ mode: 'parallel' });

const TREE = { 'package.json': '{ "name": "zip" }', 'src/a.ts': 'export const a = 1;\n', 'src/deep/b.txt': 'bee\n', 'node_modules/dep/index.js': 'module.exports = 1;\n' };

test.describe('10 Files', () => {
  test('exportZip / importZip round-trips every file, and exclude drops node_modules', async ({ host }) => {
    const rt = new Runtime(host, 'a');
    await rt.boot({ files: { ...TREE, 'bin.dat': 'x' } });
    await rt.eval(`rt.fs.writeFile('/blob.bin', new Uint8Array([0, 255, 128, 7]));`);
    const result = await host.evaluate(async () => {
      const bf = (window as any).bf;
      const a = bf.rts.a;
      const full = a.exportZip();
      const slim = a.exportZip({ exclude: ['node_modules'] });
      const b = await bf.web.startPreviewRuntime({ id: 'b', relayUrl: bf.cfg.relayUrl, node: { workerUrl: `${location.origin}/__bfwc/process-worker.js` } });
      b.importZip(full);
      const c = await bf.web.startPreviewRuntime({ id: 'c', relayUrl: bf.cfg.relayUrl, node: { workerUrl: `${location.origin}/__bfwc/process-worker.js` } });
      c.importZip(slim);
      const read = (rt: any, path: string) => (rt.fs.exists?.(path) === false || !rt.fs.isFile(path) ? null : new TextDecoder().decode(rt.fs.readFile(path)));
      return {
        a: a.fs.list().sort(),
        b: b.fs.list().sort(),
        c: c.fs.list().sort(),
        bText: read(b, '/src/deep/b.txt'),
        bBlob: Array.from(b.fs.readFile('/blob.bin')),
        fullIsZip: full[0] === 0x50 && full[1] === 0x4b,
      };
    });
    expect(result.fullIsZip).toBe(true);
    expect(result.b).toEqual(result.a);
    expect(result.bText).toBe('bee\n');
    expect(result.bBlob).toEqual([0, 255, 128, 7]);
    expect(result.c.some((p: string) => p.startsWith('/node_modules')), 'exclude drops node_modules').toBe(false);
    expect(result.c).toContain('/src/a.ts');
  });

  test('createSnapshotStore survives a reload', async ({ host }) => {
    const name = `validate-${Date.now()}`;
    const saved = await host.evaluate(async (dbName) => {
      const store = (window as any).bf.web.createSnapshotStore({ name: dbName });
      const ok = await store.save('project-1', new Uint8Array([1, 2, 3, 4]));
      return { ok, keys: await store.keys() };
    }, name);
    expect(saved).toEqual({ ok: true, keys: ['project-1'] });
    await host.reload();
    await host.waitForFunction(() => (window as any).bfReady === true);
    const loaded = await host.evaluate(async (dbName) => {
      const store = (window as any).bf.web.createSnapshotStore({ name: dbName });
      const zip = await store.load('project-1');
      return { bytes: zip ? Array.from(zip) : null, keys: await store.keys() };
    }, name);
    expect(loaded).toEqual({ bytes: [1, 2, 3, 4], keys: ['project-1'] });
  });

  test('fs.watch reports a change a page edit makes to a watched file', async ({ rt }) => {
    await rt.boot({
      files: {
        'package.json': '{}',
        'watched/note.txt': 'v1',
        'watch.js': `const fs = require('fs'); fs.watch('/home/project/watched', (type, name) => console.log('EVENT ' + type + ' ' + name)); console.log('WATCHING');`,
      },
    });
    const pid = await rt.start('node', ['watch.js']);
    await rt.waitForOutput(pid, /WATCHING/);
    await rt.writeFile('/watched/note.txt', 'v2');
    await rt.waitForOutput(pid, /EVENT (change|rename) note\.txt/);
    await rt.writeFile('/watched/new.txt', 'created');
    await rt.waitForOutput(pid, /EVENT (rename|change) new\.txt/);
    await rt.kill(pid);
  });

  test('files written by a process reach the page file system', async ({ rt }) => {
    await rt.boot({ files: { 'package.json': '{}', 'w.js': `require('fs').mkdirSync('/home/project/out', { recursive: true }); require('fs').writeFileSync('/home/project/out/r.txt', 'from-process');` } });
    expectOk(await rt.run('node', ['w.js']), 'node w.js');
    await expect.poll(() => rt.readFile('/out/r.txt')).toBe('from-process');
  });
});
