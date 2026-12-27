/** The launcher page's files: text served as text, binary (the brand mark PNG) as its exact bytes. */
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadLauncherAssets, PAGE_FILES, type LauncherAssets } from '../../src/launcher/server/launcherAssets.js';
import { servePageOrigin, type PageRouteContext } from '../../src/launcher/server/pageRoutes.js';

// Every byte value, including ones a utf8 round trip would replace with U+FFFD.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80, 0xc3, 0x28]);

const dirs: string[] = [];
afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function fakeDist(): string {
  const dist = mkdtempSync(join(tmpdir(), 'bf-page-assets-'));
  dirs.push(dist);
  writeFileSync(join(dist, 'package.json'), '{"type":"module"}');
  writeFileSync(
    join(dist, 'assets.js'),
    ['serviceWorkerSource', 'relayHtml', 'processWorkerSource', 'pythonWorkerSource', 'phpWorkerSource', 'dotnetWorkerSource', 'rustWorkerSource'].map((n) => `export const ${n} = '${n}';`).join('\n'),
  );
  mkdirSync(join(dist, 'launcher'));
  writeFileSync(join(dist, 'launcher', 'index.html'), '<h1>é</h1>');
  writeFileSync(join(dist, 'launcher', 'page.js'), 'export {};');
  writeFileSync(join(dist, 'launcher', 'launcher.css'), 'body{}');
  writeFileSync(join(dist, 'launcher', 'brand-mark.png'), PNG);
  return dist;
}

interface Answer {
  status: number;
  headers: Record<string, string>;
  body: Buffer | string | undefined;
}

async function request(method: string, path: string, assets: LauncherAssets): Promise<Answer> {
  const answer: Answer = { status: 0, headers: {}, body: undefined };
  const req = { method, headers: {}, url: path } as unknown as IncomingMessage;
  const res = {
    writeHead(status: number, headers: Record<string, string>) {
      answer.status = status;
      answer.headers = headers;
    },
    end(body?: Buffer | string) {
      answer.body = body;
    },
  } as unknown as ServerResponse;
  const hosts = { appOriginTemplate: 'http://{key}.localhost:1', relayOrigin: 'http://127.0.0.1:2' };
  await servePageOrigin(req, res, new URL(path, 'http://localhost:3'), { hosts, assets } as unknown as PageRouteContext);
  return answer;
}

describe('launcher page assets', () => {
  it('serves only generated module chunks with the page script headers', async () => {
    const dist = fakeDist();
    const chunks = join(dist, 'launcher', 'chunks');
    mkdirSync(chunks);
    writeFileSync(join(chunks, 'AB12CD34.js'), 'export const value = 1;');
    writeFileSync(join(chunks, 'AB12CD34.js.map'), 'source map');
    writeFileSync(join(chunks, 'other.js'), 'private');
    const assets = await loadLauncherAssets(dist);
    const chunk = await request('GET', '/launcher/chunks/AB12CD34.js', assets);
    expect(chunk.status).toBe(200);
    expect(chunk.body).toEqual(Buffer.from('export const value = 1;'));
    expect(chunk.headers['Content-Type']).toBe('text/javascript; charset=utf-8');
    expect((await request('HEAD', '/launcher/chunks/AB12CD34.js', assets)).body).toBeUndefined();
    for (const name of ['AB12CD34.js.map', 'other.js', 'UNKNOWN1.js', 'constructor']) {
      expect((await request('GET', '/launcher/chunks/' + name, assets)).status).toBe(404);
    }
  });

  it('regression: the brand mark is a binary page file served as image/png', () => {
    expect(PAGE_FILES['brand-mark.png']).toEqual({ type: 'image/png', binary: true, optional: true });
    expect(PAGE_FILES['page.js']!.binary).toBeUndefined();
  });

  it('regression: an asset folder from an older release (no brand mark) still loads, and the mark answers 404', async () => {
    const dist = fakeDist();
    unlinkSync(join(dist, 'launcher', 'brand-mark.png'));
    const assets = await loadLauncherAssets(dist);
    expect(assets.page['brand-mark.png']).toBeUndefined();
    expect(assets.page['page.js']).toBe('export {};');
    expect((await request('GET', '/launcher/brand-mark.png', assets)).status).toBe(404);
    expect((await request('GET', '/', assets)).status).toBe(200);
  });

  it('a required page file that is missing still fails the load', async () => {
    const dist = fakeDist();
    unlinkSync(join(dist, 'launcher', 'launcher.css'));
    await expect(loadLauncherAssets(dist)).rejects.toThrow(/launcher\.css/);
  });

  it('regression: binary files load as exact bytes, text files as strings', async () => {
    const assets = await loadLauncherAssets(fakeDist());
    expect(Buffer.isBuffer(assets.page['brand-mark.png'])).toBe(true);
    expect((assets.page['brand-mark.png'] as Buffer).equals(PNG)).toBe(true);
    expect(assets.page['index.html']).toBe('<h1>é</h1>');
    expect(assets.page['launcher.css']).toBe('body{}');
  });

  it('regression: GET /launcher/brand-mark.png returns the exact bytes with image/png and the page headers', async () => {
    const assets = await loadLauncherAssets(fakeDist());
    const png = await request('GET', '/launcher/brand-mark.png', assets);
    const css = await request('GET', '/launcher/launcher.css', assets);
    expect(png.status).toBe(200);
    expect(png.headers['Content-Type']).toBe('image/png');
    expect(png.headers['Content-Length']).toBe(String(PNG.byteLength));
    expect((png.body as Buffer).equals(PNG)).toBe(true);
    // The same caching and security headers as another page asset.
    const { 'Content-Type': _a, 'Content-Length': _b, ...pngRest } = png.headers;
    const { 'Content-Type': _c, 'Content-Length': _d, ...cssRest } = css.headers;
    expect(pngRest).toEqual(cssRest);
  });

  it('regression: HEAD /launcher/brand-mark.png has the headers and no body', async () => {
    const png = await request('HEAD', '/launcher/brand-mark.png', await loadLauncherAssets(fakeDist()));
    expect(png.status).toBe(200);
    expect(png.headers['Content-Type']).toBe('image/png');
    expect(png.headers['Content-Length']).toBe(String(PNG.byteLength));
    expect(png.body).toBeUndefined();
  });

  it('text assets are unchanged', async () => {
    const assets = await loadLauncherAssets(fakeDist());
    const css = await request('GET', '/launcher/launcher.css', assets);
    expect(css.headers['Content-Type']).toBe('text/css; charset=utf-8');
    expect((css.body as Buffer).toString('utf8')).toBe('body{}');
    const js = await request('GET', '/launcher/page.js', assets);
    expect(js.headers['Content-Type']).toBe('text/javascript; charset=utf-8');
    const index = await request('GET', '/', assets);
    expect(index.headers['Content-Type']).toBe('text/html; charset=utf-8');
    expect((index.body as Buffer).toString('utf8')).toBe('<h1>é</h1>');
  });

  it('an unknown path under /launcher/ still 404s', async () => {
    const assets = await loadLauncherAssets(fakeDist());
    expect((await request('GET', '/launcher/nope.png', assets)).status).toBe(404);
    expect((await request('GET', '/launcher/constructor', assets)).status).toBe(404);
  });
});
