/** The package names the npm packages inside its bundles, with their licence texts (scripts/lib/thirdPartyNotices.mjs). */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error a plain build script, without types
import { BUNDLERS, NOTICES_FILE, SUPPLIED, VENDORED, noticesText, recordBundles, recordedFiles } from '../scripts/lib/thirdPartyNotices.mjs';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const source = (file: string) => readFileSync(join(packageDir, file), 'utf8').replaceAll('\r\n', '\n');

let root: string;
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const library = (name: string, version: string, licence: string | null, license = 'MIT') => {
  put(`node_modules/${name}/package.json`, JSON.stringify({ name, version, license }));
  if (licence !== null) put(`node_modules/${name}/LICENSE`, licence);
  return join(root, `node_modules/${name}/lib/index.js`);
};
const text = (files: string[], options = {}): string => noticesText(files, { vendored: [], ...options });

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'bfwc-notices-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the third-party notices', () => {
  it('regression: name each bundled package and version once with its text, and leave our own out', () => {
    const files = [library('a', '1.0.0', 'MIT, Copyright A\r\n'), library('@s/b', '2.0.0', 'MIT, Copyright A\n'), library('@seanhogg/own', '1.0.0', 'ours'), join(root, 'src/index.ts')];
    const notices = text(files);
    expect(notices).toMatch(/^-{78}\n@s\/b 2\.0\.0, a 1\.0\.0\n-{78}$/m);
    expect(notices.match(/Copyright A/g)).toHaveLength(1);
    expect(notices).not.toContain('ours');
  });

  it('regression: the build stops on a package without a licence text or with a licence nobody accepted', () => {
    const bare = library('bare', '1.0.0', null);
    expect(() => text([bare, library('left', '1.0.0', 'GPL', 'GPL-3.0')])).toThrow(/bare 1\.0\.0 carries no licence file[\s\S]*left 1\.0\.0 declares "GPL-3\.0"/);
    put('texts/bare.txt', 'Copyright Bare');
    const options = { texts: join(root, 'texts'), supplied: { bare: { version: '1.0.0', file: 'bare.txt', url: 'https://up' } } };
    expect(text([bare], options)).toContain('This is https://up\n\nCopyright Bare');
    expect(() => text([library('bare', '1.1.0', null)], options)).toThrow(/has the text of 1\.0\.0: compare it again/);
  });

  it('regression: every bundling script has to record, and a record is read once', () => {
    const dir = join(root, 'records');
    const outputs = { 'x.js': { inputs: { 'a.js': { bytesInOutput: 3 }, 'dropped.js': { bytesInOutput: 0 }, '(disabled):b.js': { bytesInOutput: 9 } } } };
    recordBundles(BUNDLERS[0], [{ outputs }], dir);
    expect(() => recordedFiles(dir)).toThrow(/ENOENT/);
    recordBundles(BUNDLERS[1], [{ outputs }], dir);
    expect(recordedFiles(dir)).toEqual([join(process.cwd(), 'a.js')]);
    expect(existsSync(dir)).toBe(false);
  });

  it('regression: both bundling scripts record every bundle, and the package publishes the file', () => {
    // regression: the workers carried sucrase, drizzle-orm, yaml and others, and the package named none of them.
    for (const [bundler, script] of [['workers', 'scripts/build-sw.mjs'], ['launcher', 'scripts/build-launcher.mjs']]) {
      expect(source(script!).match(/await build\(/g)).toHaveLength(source(script!).match(/metafile: true/g)!.length);
      expect(source(script!)).toContain(`recordBundles('${bundler}', `);
    }
    const { files, scripts } = JSON.parse(source('package.json'));
    expect(files).toContain(NOTICES_FILE);
    expect(scripts.build).toMatch(/build-sw\.mjs && node scripts\/build-launcher\.mjs && node scripts\/build-notices\.mjs$/);
  });

  it('regression: the kept texts are the upstream ones, and the vendored engine brings its three', () => {
    const hash = createHash('sha256').update(source(`scripts/licenses/${SUPPLIED['drizzle-orm'].file}`)).digest('hex');
    expect(hash).toBe('c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4');
    const notices: string = noticesText([]);
    for (const { files } of VENDORED) expect(files).toEqual(['LICENSE-vado', 'NOTICE-vado', 'LICENSE-valkey']);
    expect(notices).toContain('Copyright (c) 2024-present, Valkey');
  });
});
