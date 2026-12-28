import { describe, expect, it } from 'vitest';
import { kernelWith, readAll, runNode } from './helpers.js';

const script = (body: string) => ({ 'index.js': body });

describe('node builtins', () => {
  it('fs: sync, callback and promise forms with Node error codes', async () => {
    const { output, code } = await runNode(
      script(`
        const fs = require('fs');
        fs.mkdirSync('/data/deep', { recursive: true });
        fs.writeFileSync('/data/a.txt', 'one');
        fs.appendFileSync('/data/a.txt', '+two');
        console.log(fs.readFileSync('/data/a.txt', 'utf8'), fs.existsSync('/data/deep'), fs.statSync('/data/a.txt').size);
        console.log(fs.readdirSync('/data', { withFileTypes: true }).map((d) => d.name + (d.isDirectory() ? '/' : '')).join(','));
        try { fs.readFileSync('/nope') } catch (e) { console.log(e.code, e.syscall) }
        fs.renameSync('/data/a.txt', '/data/deep/b.txt');
        fs.readFile('/data/deep/b.txt', 'utf8', (err, text) => {
          console.log('cb', err, text);
          fs.promises.writeFile('/data/c.json', '{"x":1}').then(() => fs.promises.readFile('/data/c.json', 'utf8')).then((t) => console.log('promise', JSON.parse(t).x));
        });
      `),
    );
    expect(output).toBe('one+two true 7\na.txt,deep/\nENOENT open\ncb null one+two\npromise 1\n');
    expect(code).toBe(0);
  });

  it('fs: streams, fds and watch', async () => {
    const { output } = await runNode(
      script(`
        const fs = require('fs');
        fs.writeFileSync('/in.txt', 'x'.repeat(100000));
        const fd = fs.openSync('/fd.txt', 'w'); fs.writeSync(fd, 'abc'); fs.closeSync(fd);
        const watcher = fs.watch('/', (event, name) => { if (name === 'out.txt') { console.log('watch', event); watcher.close(); } });
        fs.createReadStream('/in.txt').pipe(fs.createWriteStream('/out.txt')).on('finish', () => {
          console.log(fs.readFileSync('/out.txt', 'utf8').length, fs.readFileSync('/fd.txt', 'utf8'));
        });
      `),
    );
    expect(output).toContain('watch rename');
    expect(output).toContain('100000 abc');
  });

  it('preserves offsets and the file cursor across positional vectored writes and short reads', async () => {
    const { output, code } = await runNode(script(`
      const fs = require('fs');
      fs.writeFileSync('/vector', '123456');
      const fd = fs.openSync('/vector', 'r+');
      const bytes = Buffer.from('_abc_');
      fs.writevSync(fd, [bytes.subarray(1, 3), bytes.subarray(3, 4)], 1);
      const out = Buffer.from('.....');
      console.log(fs.readvSync(fd, [out.subarray(1, 3), out.subarray(3)], 4), out.toString());
      console.log(fs.readvSync(fd, [out.subarray(0, 2), out.subarray(2)]), out.toString());
      fs.closeSync(fd);
    `));
    expect(code).toBe(0);
    expect(output).toBe('2 .56..\n5 1abc5\n');
  });

  it('fs: vectored writev/readv in sync and callback forms', async () => {
    const { output, code } = await runNode(
      script(`
        const fs = require('fs');
        const fd = fs.openSync('/v.txt', 'w');
        const n = fs.writevSync(fd, [Buffer.from('ab'), Buffer.from('cd')]);
        fs.writev(fd, [Buffer.from('ef')], (err, written) => {
          fs.closeSync(fd);
          const rd = fs.openSync('/v.txt', 'r');
          const a = Buffer.alloc(3), b = Buffer.alloc(5);
          console.log(n, err, written, fs.readvSync(rd, [a, b]), a.toString(), b.toString('utf8', 0, 3));
        });
      `),
    );
    expect(output).toBe('4 null 2 6 abc def\n');
    expect(code).toBe(0);
  });

  it("zlib: Node's internal _processChunk/_handle, which minizlib (tar) drives", async () => {
    const { output } = await runNode(
      script(`
        const zlib = require('zlib');
        const gz = zlib.gzipSync('hello tar');
        const unzip = new zlib.Unzip();
        const close = unzip._handle.close; unzip._handle.close = () => {};
        const head = unzip._processChunk(gz.subarray(0, 8), zlib.constants.Z_NO_FLUSH);
        const rest = unzip._processChunk(gz.subarray(8), zlib.constants.Z_FINISH);
        unzip._handle.close = close;
        console.log(Buffer.concat([head, rest]).toString());
      `),
    );
    expect(output).toBe('hello tar\n');
  });

  it('vm: the context is the global object of the code it runs', async () => {
    const { output } = await runNode(
      script(`
        const vm = require('vm');
        const ctx = { b: 1 };
        const result = vm.runInNewContext('globalThis.m = globalThis.m || {}; globalThis.m.a = b + 1; c = JSON.stringify([b]); typeof require', ctx);
        console.log(ctx.m.a, ctx.c, result, typeof globalThis.m);
      `),
    );
    expect(output).toBe('2 [1] undefined undefined\n');
  });

  it('path, url, querystring, util, os', async () => {
    const { output } = await runNode(
      script(`
        const path = require('path'), url = require('url'), qs = require('querystring'), util = require('util'), os = require('os');
        console.log(path.join('/a', '../b', 'c.js'), path.relative('/a/b', '/a/c/d'), path.extname('x.tar.gz'), path.resolve('rel'), path.parse('/x/y.z').name);
        const u = url.parse('http://user:pw@host.com:8080/p/a?q=1#h', true);
        console.log(u.hostname, u.port, u.pathname, u.query.q, u.hash, url.fileURLToPath('file:///a/b'));
        console.log(qs.stringify({ a: [1, 2], b: 'x y' }), qs.parse('a=1&a=2&b=x%20y').a.length);
        console.log(util.format('%s=%d %j', 'n', 5, { k: 1 }), util.inspect(new Map([[1, 'a']])), util.types.isPromise(Promise.resolve()));
        console.log(os.platform(), os.EOL === '\\n', typeof os.cpus().length);
      `),
    );
    expect(output).toBe(
      '/b/c.js ../c/d .gz /rel y\n' +
        'host.com 8080 /p/a 1 #h /a/b\n' +
        'a=1&a=2&b=x%20y 2\n' +
        "n=5 {\"k\":1} Map(1) { 1 => 'a' } true\n" +
        'linux true number\n',
    );
  });

  it('Buffer and crypto digests', async () => {
    const { output } = await runNode(
      script(`
        const crypto = require('crypto');
        const b = Buffer.from('héllo');
        console.log(b.length, b.toString('base64'), Buffer.from('aGk=', 'base64').toString(), Buffer.concat([Buffer.from('a'), Buffer.from('b')]).toString('hex'));
        console.log(b.slice(0, 1).toString(), b.readUInt8(0), Buffer.alloc(3, 'ab').toString(), Buffer.isBuffer(b), b.equals(Buffer.from('héllo')));
        for (const algo of ['md5', 'sha1', 'sha256', 'sha512']) console.log(crypto.createHash(algo).update('abc').digest('hex'));
        console.log(crypto.createHmac('sha256', 'key').update('The quick brown fox jumps over the lazy dog').digest('hex'));
        console.log(crypto.randomBytes(8).length, crypto.randomUUID().length);
      `),
    );
    expect(output.split('\n')).toEqual([
      '6 aMOpbGxv hi 6162',
      'h 104 aba true true',
      '900150983cd24fb0d6963f7d28e17f72',
      'a9993e364706816aba3e25717850c26c9cd0d89d',
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
      'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8',
      '8 36',
      '',
    ]);
  });

  it("crypto: random bytes survive a guest that routes getRandomValues back to randomFillSync (esbuild's loader)", async () => {
    const { output, code } = await runNode(
      script(`
        const crypto = require('crypto');
        const target = globalThis.crypto;
        const original = Object.getOwnPropertyDescriptor(target, 'getRandomValues');
        Object.defineProperty(target, 'getRandomValues', { configurable: true, writable: true, value: (b) => crypto.randomFillSync(b) });
        try {
          console.log(crypto.randomBytes(8).length, crypto.randomFillSync(new Uint8Array(4)).length, target.getRandomValues(new Uint8Array(2)).length, typeof crypto.randomInt(10));
        } finally {
          if (original) Object.defineProperty(target, 'getRandomValues', original); else delete target.getRandomValues;
        }
      `),
    );
    expect(output).toBe('8 4 2 number\n');
    expect(code).toBe(0);
  });

  it('events, streams (pipeline, Transform, async iteration) and zlib', async () => {
    const { output } = await runNode(
      script(`
        const { EventEmitter, once } = require('events');
        const { Readable, Transform, Writable, pipeline } = require('stream');
        const zlib = require('zlib');
        function Legacy() { EventEmitter.call(this); }
        require('util').inherits(Legacy, EventEmitter);
        const legacy = new Legacy();
        legacy.once('ping', (v) => console.log('ping', v));
        legacy.emit('ping', 1); legacy.emit('ping', 2);
        const upper = new Transform({ transform(chunk, _e, cb) { cb(null, chunk.toString().toUpperCase()); } });
        let out = '';
        pipeline(Readable.from(['a', 'b', 'c']), upper, new Writable({ write(c, _e, cb) { out += c; cb(); } }), (err) => {
          console.log('pipeline', err, out);
          const packed = zlib.gzipSync('hello '.repeat(50));
          console.log('zlib', zlib.gunzipSync(packed).toString().length, packed.length < 300);
          (async () => { let s = ''; for await (const c of Readable.from(['x', 'y'])) s += c; console.log('iter', s); })();
        });
      `),
    );
    expect(output).toBe('ping 1\npipeline null ABC\nzlib 300 true\niter xy\n');
  });

  it('child_process runs node scripts in the runtime and fails clearly for others', async () => {
    const { output } = await runNode({
      'index.js': `
        const cp = require('child_process');
        cp.exec('node child.js', (err, stdout) => {
          console.log('exec', err, JSON.stringify(stdout));
          const child = cp.spawn('node', ['child.js']);
          child.stdout.on('data', (d) => console.log('spawn', String(d).trim()));
          child.on('close', (c) => {
            console.log('close', c);
            cp.spawn('definitely-not-here').on('error', (e) => console.log('error', e.code));
            try { cp.execSync('ls') } catch (e) { console.log('sync', e.code) }
          });
        });
      `,
      'child.js': 'console.log("from child")',
    });
    expect(output).toBe('exec null "from child\\n"\nspawn from child\nclose 0\nsync ERR_FEATURE_UNAVAILABLE_ON_PLATFORM\nerror ENOENT\n');
  });

  it('builtin classes can be subclassed the pre-ES2015 way (Ctor.call(this))', async () => {
    // iconv-lite (under body-parser) does exactly this with StringDecoder.
    const { output } = await runNode(
      script(`
        const util = require('util');
        const { StringDecoder } = require('string_decoder');
        const { Readable } = require('stream');
        function Decoder(enc) { StringDecoder.call(this, enc); }
        util.inherits(Decoder, StringDecoder);
        const bytes = Buffer.from('é');
        const d = new Decoder('utf8');
        console.log(d.write(bytes.subarray(0, 1)) + d.write(bytes.subarray(1)), d instanceof StringDecoder);
        function Source() { Readable.call(this, { read() {} }); }
        util.inherits(Source, Readable);
        const s = new Source(); s.on('data', (c) => console.log('data', String(c))); s.push('x'); s.push(null);
      `),
    );
    expect(output).toBe('é true\ndata x\n');
  });

  it('wasi: preview1 stdio, environ, files under a preopen, and proc_exit through start()', async () => {
    // napi-rs wasm32-wasip1 bindings (oxc-parser, under Nuxt) instantiate against this import object.
    const { output } = await runNode(
      script(`
        const { WASI } = require('node:wasi');
        const fs = require('fs');
        fs.mkdirSync('/data');
        const wasi = new WASI({ version: 'preview1', env: { A: '1' }, preopens: { '/': '/' } });
        const memory = new WebAssembly.Memory({ initial: 1 });
        wasi.initialize({ exports: { memory } });
        const w = wasi.getImportObject().wasi_snapshot_preview1;
        const bytes = new Uint8Array(memory.buffer);
        const view = new DataView(memory.buffer);
        const put = (at, text) => { const b = new TextEncoder().encode(text); bytes.set(b, at); return b.length; };
        const iov = (at, buf, len) => { view.setUint32(at, buf, true); view.setUint32(at + 4, len, true); };
        iov(0, 100, put(100, 'to stdout\\n'));
        console.log('fd_write', w.fd_write(1, 0, 1, 50), view.getUint32(50, true));
        console.log('environ', w.environ_sizes_get(60, 64), view.getUint32(60, true), view.getUint32(64, true));
        console.log('prestat', w.fd_prestat_get(3, 70), view.getUint32(74, true));
        const pathLen = put(200, 'data/out.txt');
        console.log('open', w.path_open(3, 0, 200, pathLen, 1 | 8, 0n, 0n, 0, 80));
        const fd = view.getUint32(80, true);
        iov(8, 300, put(300, 'written by wasi'));
        console.log('write', w.fd_write(fd, 8, 1, 50), fs.readFileSync('/data/out.txt', 'utf8'));
        console.log('seek+read', w.fd_seek(fd, 8n, 0, 90), (iov(16, 400, 7), w.fd_read(fd, 16, 1, 50)), new TextDecoder().decode(bytes.subarray(400, 407)));
        console.log('missing', w.path_open(3, 0, 500, put(500, 'nope'), 0, 0n, 0n, 0, 80), 'socket', w.sock_accept(0, 0, 0));
        console.log('keys', Object.keys(w).includes('path_open'), Object.keys(w).length, 'absolute', w.path_open(3, 0, 600, put(600, '/etc/passwd'), 0, 0n, 0n, 0, 80), 'escape', (() => { const jail = new WASI({ preopens: { '/d': '/data' } }); jail.initialize({ exports: { memory } }); return jail.wasiImport.path_open(3, 0, 620, put(620, '../x'), 0, 0n, 0n, 0, 80); })());
        console.log('random', w.random_get(700, 16), bytes.subarray(700, 716).some((b) => b !== 0), 'clock', w.clock_time_get(9, 0n, 720), w.fd_seek(1, 0n, 0, 90), 'badiov', w.fd_write(1, 65530, 1, 50), 'badclock', w.clock_time_get(0, 0n, 65535));
        try { new WASI({ version: 'unstable' }); console.log('unstable ok'); } catch (e) { console.log('unstable', e instanceof TypeError); }
        const runner = new WASI({ version: 'preview1' });
        console.log('exit', runner.start({ exports: { memory: new WebAssembly.Memory({ initial: 1 }), _start: () => runner.wasiImport.proc_exit(7) } }));
        // a module importing a socket call and proc_exit instantiates against getImportObject()
        const wasm = new Uint8Array([
          0, 97, 115, 109, 1, 0, 0, 0,
          1, 15, 3, 96, 3, 127, 127, 127, 1, 127, 96, 1, 127, 0, 96, 0, 0,
          2, 73, 2, 22, ...new TextEncoder().encode('wasi_snapshot_preview1'), 11, ...new TextEncoder().encode('sock_accept'), 0, 0,
          22, ...new TextEncoder().encode('wasi_snapshot_preview1'), 9, ...new TextEncoder().encode('proc_exit'), 0, 1,
          3, 2, 1, 2,
          5, 3, 1, 0, 1,
          7, 19, 2, 6, ...new TextEncoder().encode('memory'), 2, 0, 6, ...new TextEncoder().encode('_start'), 0, 2,
          10, 17, 1, 15, 0, 65, 0, 65, 0, 65, 0, 16, 0, 26, 65, 3, 16, 1, 11,
        ]);
        const guest = new WASI({ version: 'preview1' });
        console.log('module exit', guest.start(new WebAssembly.Instance(new WebAssembly.Module(wasm), guest.getImportObject())));
      `),
    );
    expect(output.split('\n').filter(Boolean)).toEqual([
      'to stdout',
      'fd_write 0 10',
      'environ 0 1 4',
      'prestat 0 1',
      'open 0',
      'write 0 written by wasi',
      'seek+read 0 0 by wasi',
      'missing 44 socket 52',
      'keys true 46 absolute 76 escape 76',
      'random 0 true clock 28 70 badiov 21 badclock 21',
      'unstable true',
      'exit 7',
      'module exit 3',
    ]);
  });

  it('wasi: shared memory, create/write/seek/read on one fd, O_EXCL, closed fds, and closeAll after start()', async () => {
    const { output } = await runNode(
      script(`
        const { WASI } = require('node:wasi');
        const setup = (memory) => {
          const wasi = new WASI({ version: 'preview1', preopens: { '/': '/' } });
          wasi.initialize({ exports: { memory } });
          const bytes = new Uint8Array(memory.buffer);
          const view = new DataView(memory.buffer);
          const put = (at, text) => { const b = new TextEncoder().encode(text); bytes.set(b, at); return b.length; };
          const iov = (at, buf, len) => { view.setUint32(at, buf, true); view.setUint32(at + 4, len, true); };
          return { wasi, w: wasi.wasiImport, bytes, view, put, iov };
        };
        const shared = setup(new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true }));
        console.log('shared', shared.w.random_get(100, 8), shared.w.path_open(3, 0, 200, shared.put(200, 'shared.txt'), 1, 0n, 0n, 0, 80));
        const { w, wasi, bytes, view, put, iov } = setup(new WebAssembly.Memory({ initial: 1 }));
        console.log('open', w.path_open(3, 0, 200, put(200, 'rw.txt'), 1 | 8, 0n, 0n, 0, 80));
        const fd = view.getUint32(80, true);
        iov(0, 300, put(300, 'hello'));
        console.log('write', w.fd_write(fd, 0, 1, 50), view.getUint32(50, true), 'seek', w.fd_seek(fd, 0n, 0, 90));
        iov(8, 400, 5);
        console.log('read', w.fd_read(fd, 8, 1, 50), new TextDecoder().decode(bytes.slice(400, 405)));
        console.log('excl', w.path_open(3, 0, 200, 6, 1 | 4, 0n, 0n, 0, 80));
        console.log('close', w.fd_close(fd), 'again', w.fd_write(fd, 0, 1, 50), w.fd_close(fd));
        const runner = setup(new WebAssembly.Memory({ initial: 1 }));
        let held;
        runner.wasi = new WASI({ preopens: { '/': '/' } });
        const mem = new WebAssembly.Memory({ initial: 1 });
        const v = new DataView(mem.buffer);
        new Uint8Array(mem.buffer).set(new TextEncoder().encode('held.txt'), 200);
        console.log('start', runner.wasi.start({ exports: { memory: mem, _start: () => { console.log('held open', runner.wasi.wasiImport.path_open(3, 0, 200, 8, 1, 0n, 0n, 0, 80)); held = v.getUint32(80, true); } } }));
        console.log('after start', runner.wasi.wasiImport.fd_write(held, 0, 0, 50));
      `),
    );
    expect(output.split('\n').filter(Boolean)).toEqual([
      'shared 0 0',
      'open 0',
      'write 0 5 seek 0',
      'read 0 hello',
      'excl 20',
      'close 0 again 8 8',
      'held open 0',
      'start 0',
      'after start 8',
    ]);
  });

  it("fs streams can be subclassed graceful-fs's way (apply on its own object, its own open)", async () => {
    // webpack's persistent cache writes through graceful-fs, which wraps fs.WriteStream like this.
    const { output } = await runNode(
      script(`
        const fs = require('fs');
        fs.writeFileSync('/in.txt', 'hello');
        function GracefulWrite(path, options) {
          if (this instanceof GracefulWrite) return fs.WriteStream.apply(this, arguments), this;
          return GracefulWrite.apply(Object.create(GracefulWrite.prototype), arguments);
        }
        GracefulWrite.prototype = Object.create(fs.WriteStream.prototype);
        GracefulWrite.prototype.open = function () {
          fs.open(this.path, this.flags, this.mode, (err, fd) => { this.fd = fd; this.emit('open', fd); });
        };
        const out = new GracefulWrite('/out.txt');
        out.on('open', () => console.log('opened', typeof out.fd));
        out.on('finish', () => console.log('wrote', fs.readFileSync('/out.txt', 'utf8'), out instanceof fs.WriteStream));
        out.write('a');
        out.end('b');
        const input = fs.ReadStream.call(Object.create(fs.ReadStream.prototype), '/in.txt');
        input.on('data', (chunk) => console.log('read', String(chunk)));
      `),
    );
    expect(output.split('\n').filter(Boolean).sort()).toEqual(['opened number', 'read hello', 'wrote ab true']);
  });

  it('readline reads lines from stdin', async () => {
    const { output } = await runNode(
      script(`
        const rl = require('readline').createInterface({ input: process.stdin });
        const lines = [];
        rl.on('line', (l) => lines.push(l));
        rl.on('close', () => console.log(lines.join('|')));
      `),
      'index.js',
      [],
      { input: 'one\ntwo\r\nthree' },
    );
    expect(output).toBe('one|two|three\n');
  });
});

describe('node http', () => {
  it('serves requests on a virtual port and announces the listening server', async () => {
    const kernel = kernelWith({
      'server.js': `
        const http = require('http');
        const server = http.createServer((req, res) => {
          let body = '';
          req.on('data', (c) => body += c);
          req.on('end', () => {
            res.setHeader('x-path', req.url);
            res.writeHead(201, { 'content-type': 'text/plain' });
            res.end(req.method + ' ' + body + ' ' + req.headers['content-length']);
          });
        });
        server.listen(3000, () => console.log('listening', server.address().port));
      `,
    });
    const ready = new Promise<[number, string]>((resolve) => kernel.servers.onListening(({ port, url }) => resolve([port, url])));
    const proc = kernel.run('node', ['server.js']);
    const output = readAll(proc.combinedOutput);
    expect(await ready).toEqual([3000, 'http://localhost:3000/']);
    const response = await kernel.request(3000, { method: 'POST', url: '/echo?x=1', body: new TextEncoder().encode('payload') });
    expect(response?.status).toBe(201);
    expect(response?.headers['x-path']).toBe('/echo?x=1');
    expect(new TextDecoder().decode(response?.body)).toBe('POST payload 7'); // content-length is synthesised for body parsers
    proc.kill();
    expect(await proc.wait()).toBe(143);
    expect(await output).toBe('listening 3000\n');
    expect(kernel.ports.has(3000)).toBe(false);
  });

  it('reaches its own servers over loopback with http.get and fetch, then exits once closed', async () => {
    const { output, code } = await runNode(
      script(`
        const http = require('http');
        const server = http.createServer((req, res) => res.end('pong ' + req.url)).listen(0, async () => {
          const port = server.address().port;
          http.get('http://localhost:' + port + '/a', (res) => {
            let s = ''; res.on('data', (c) => s += c); res.on('end', async () => {
              console.log(res.statusCode, s);
              const r = await fetch('http://127.0.0.1:' + port + '/b');
              console.log(r.status, await r.text());
              server.close();
            });
          });
        });
      `),
    );
    expect(output).toBe('200 pong /a\n200 pong /b\n');
    expect(code).toBe(0);
  });
});
