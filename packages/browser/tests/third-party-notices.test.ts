/** The package names the npm packages inside its bundles, with their licence texts (scripts/lib/thirdPartyNotices.mjs). */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error a plain build script, without types
import { BUNDLERS, CONTAINED, NOTICES_FILE, SUPPLIED, VENDORED, noticesText, recordBundles, recordedFiles } from '../scripts/lib/thirdPartyNotices.mjs';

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
const text = (files: string[], options = {}): string => noticesText(files, { root, vendored: [], ...options });

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'bfwc-notices-')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the third-party notices', () => {
  it('regression: name each bundled package and version once with its text, and leave our own out', () => {
    const own = library('@seanhogg/own', '1.0.0', 'ours');
    put('node_modules/@seanhogg/own/lib/index.js.map', JSON.stringify({ sources: ['../src/index.ts'] }));
    const files = [library('a', '1.0.0', 'MIT, Copyright A\r\n'), library('@s/b', '2.0.0', 'MIT, Copyright A\n'), own, join(root, 'src/index.ts')];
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

  it('regression: a package with only a NOTICE or a list of others\' licences counts as unlicensed', () => {
    const bare = library('noticed', '1.0.0', null);
    put('node_modules/noticed/NOTICE', 'Copyright N');
    put('node_modules/noticed/LICENSE-THIRD-PARTY', 'MIT, Copyright T');
    expect(() => text([bare])).toThrow(/noticed 1\.0\.0 carries no licence file/);
    put('node_modules/noticed/LICENSE', 'MIT, Copyright L');
    for (const part of ['Copyright N', 'Copyright T', 'Copyright L']) expect(text([bare])).toContain(part);
  });

  it('regression: esbuild-wasm brings the licence of Go, for the version it was read in', () => {
    // regression: its LICENSE.md is esbuild's own; the Go loader inside it was named nowhere.
    const [name, { version }] = Object.entries<{ version: string }>(CONTAINED)[0]!;
    expect(text([library(name, version, 'MIT, Copyright E')])).toMatch(/^Go 1\.23\.1\n-{78}\n[\s\S]*Copyright \(c\) 2009 The Go Authors/m);
    expect(() => text([library(name, '9.0.0', 'MIT')])).toThrow(/is 9\.0\.0; CONTAINED .* says what 0\.24\.2 carries inside/);
  });

  it('regression: a package of ours brings its notices, or its source maps show only our own source', () => {
    // regression: every @seanhogg package was skipped without a word.
    const own = library('@seanhogg/own', '1.0.0', 'ours');
    expect(() => text([own])).toThrow(/@seanhogg\/own 1\.0\.0 carries no THIRD_PARTY_NOTICES, and no source map shows .*: lib\/index\.js/);
    put('node_modules/@seanhogg/own/lib/index.js.map', JSON.stringify({ sources: ['../src/index.ts', '../../../x/index.js'] }));
    expect(() => text([own])).toThrow(/no source map shows/);
    put('node_modules/@seanhogg/own/THIRD_PARTY_NOTICES', 'Copyright Inside');
    expect(text([own])).toContain('Copyright Inside');
  });

  it('regression: a linked folder that is not ours, and an empty notices file of ours, stop the build', () => {
    // regression: such a folder counted as our own source, and an empty file as notices.
    put('linked/package.json', JSON.stringify({ name: 'foreign', version: '1.0.0' }));
    expect(() => text([join(root, 'linked/lib/index.js')])).toThrow(/foreign is bundled from .*linked, which is no installed package and not one of ours/);
    const own = library('@seanhogg/own', '1.0.0', 'ours');
    put('node_modules/@seanhogg/own/THIRD_PARTY_NOTICES', ' \n');
    expect(() => text([own])).toThrow(/@seanhogg\/own 1\.0\.0: its THIRD_PARTY_NOTICES is empty/);
  });

  it('regression: a file outside the package that no package.json claims stops the build by name', () => {
    // regression: an import of ../../../some-download/lib.js counted as our own source and shipped without a notice.
    const own = join(root, 'package');
    put('package/src/index.ts', '');
    put('some-download/lib.js', '');
    expect(() => text([join(root, 'some-download/lib.js')], { root: own })).toThrow(/some-download.lib\.js is bundled from outside .*package, and no package\.json says what it is/);
    // A folder whose name only starts like the package's is outside it too.
    put('package-copy/lib.js', '');
    expect(() => text([join(root, 'package-copy/lib.js')], { root: own })).toThrow(/package-copy.lib\.js is bundled from outside/);
    expect(() => text([join(own, 'src/index.ts')], { root: own })).not.toThrow();
  });

  it('regression: a package.json above the package is not read for our own source', () => {
    // regression: the walk went up to the drive, so a stray manifest in the home folder made our source somebody else's.
    put('package.json', JSON.stringify({ name: 'stray', version: '1.0.0' }));
    put('package/src/deep/index.ts', '');
    expect(() => text([join(root, 'package/src/deep/index.ts')], { root: join(root, 'package') })).not.toThrow();
  });

  it('regression: the core package names the Node.js code ported into it, and the bundles repeat that', () => {
    const notices = text([join(packageDir, '../core/dist/node/utilParseArgs.js')], { root: packageDir });
    expect(notices).toMatch(/@seanhogg\/builderforce-webcontainers-core [\s\S]*Copyright Node\.js contributors\. All rights reserved\./);
    expect(JSON.parse(source('../core/package.json')).files).toContain(NOTICES_FILE);
    // Every file that says it was ported is named there.
    const own = source('../core/THIRD_PARTY_NOTICES');
    const ported = execFileSync('git', ['grep', '-l', '-i', '-w', 'ported from', '--', '../core/src', 'src'], { cwd: packageDir, encoding: 'utf8' }).trim().split('\n');
    expect(ported).toContain('../core/src/node/utilParseArgs.ts');
    for (const file of ported) expect(own).toContain(file.replace('../core/', ''));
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
    expect(createHash('sha256').update(source('scripts/licenses/go-LICENSE.txt')).digest('hex')).toBe('2d36597f7117c38b006835ae7f537487207d8ec407aa9d9980794b2030cbc067');
    const notices: string = noticesText([]);
    for (const { files } of VENDORED) expect(files).toEqual(['LICENSE-vado', 'NOTICE-vado', 'LICENSE-valkey']);
    expect(notices).toContain('Copyright (c) 2024-present, Valkey');
  });
});
