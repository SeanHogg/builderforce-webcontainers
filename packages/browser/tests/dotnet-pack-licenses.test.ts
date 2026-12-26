/**
 * The .NET runtime bundle's npm package carries our LICENSE and the upstream licence and notice texts: the real
 * pack script, run on a small bundle built from fixture NuGet packages and a fixture Npgsql clone.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
// @ts-expect-error a plain build script, without types
import { missingTexts } from '../scripts/lib/dotnetLicenses.mjs';
import { DOTNET_BUNDLE, bundleDirOf } from '../src/runtimes/dotnet/dotnetBundle.js';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const RUNTIMES: Record<string, string> = { 'net10.0': '10.0.16', 'net11.0': '11.0.1' };
const ROSLYN = '5.12.0';
const EMSCRIPTEN: Record<string, string> = { '10.0.16': '3.1.56', '11.0.1': '6.0.3' };
const NPGSQL = DOTNET_BUNDLE.packages['npgsql']!.version;
const OUT = 'browser/dotnet-host/out';

let root: string;
const at = (path: string) => join(root, path);
const write = (path: string, text: string) => {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
};
const read = (path: string) => readFileSync(at(path), 'utf8');
const wasmProps = (version: string) => `nuget/microsoft.netcore.app.runtime.mono.browser-wasm/${version}/runtimes/browser-wasm/native/src/wasm-props.json`;
const writeEmscripten = (version: string, emscripten: string) => write(wasmProps(version), JSON.stringify({ items: { EmccProperties: [{ identity: 'RuntimeEmccVersion', value: emscripten }] } }));
const writeRoslynLock = (version: string) => write('browser/dotnet-host/packages.lock.json', JSON.stringify({ dependencies: Object.fromEntries(DOTNET_BUNDLE.frameworks.map((framework) => [framework, { 'Microsoft.CodeAnalysis.CSharp': { resolved: version } }])) }));
const pack = () =>
  execFileSync(process.execPath, [join(packageDir, 'scripts/pack-dotnet-runtime.mjs'), '--package', at('browser')], {
    env: { ...process.env, NUGET_PACKAGES: at('nuget') },
    encoding: 'utf8',
    stdio: 'pipe',
  });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'bfwc-pack-'));
  write('browser/package.json', JSON.stringify({ name: 'browser', version: '1.2.3', license: 'MIT' }));
  write(`${OUT}/${DOTNET_BUNDLE.index}`, JSON.stringify({ format: DOTNET_BUNDLE.indexFormat, frameworks: Object.fromEntries(DOTNET_BUNDLE.frameworks.map((framework) => [framework, bundleDirOf(framework)])) }));
  for (const framework of DOTNET_BUNDLE.frameworks) {
    const version = RUNTIMES[framework]!;
    const files = { '_framework/dotnet.js': createHash('sha256').update('loader').digest('hex') };
    write(`${OUT}/${bundleDirOf(framework)}/_framework/dotnet.js`, 'loader');
    write(`${OUT}/${bundleDirOf(framework)}/manifest.json`, JSON.stringify({ format: DOTNET_BUNDLE.format, sdkVersion: '11.0.101', runtimeVersion: version, files }));
    // The packs spell the names differently; the script finds them in either case.
    write(`nuget/microsoft.netcore.app.runtime.mono.browser-wasm/${version}/LICENSE.TXT`, `runtime licence ${version}\r\n`);
    write(`nuget/microsoft.netcore.app.runtime.mono.browser-wasm/${version}/THIRD-PARTY-NOTICES.TXT`, `runtime notices ${version}`);
    write(`nuget/microsoft.aspnetcore.app.ref/${version}/LICENSE.txt`, `aspnetcore licence ${version}`);
    write(`nuget/microsoft.aspnetcore.app.ref/${version}/THIRD-PARTY-NOTICES.TXT`, `aspnetcore notices ${version}`);
    writeEmscripten(version, EMSCRIPTEN[version]!);
  }
  write(`nuget/microsoft.codeanalysis.csharp/${ROSLYN}/ThirdPartyNotices.rtf`, 'roslyn notices');
  writeRoslynLock(ROSLYN);
  write(`browser/dotnet-host/.work/npgsql-${NPGSQL}-0123456789ab/LICENSE`, 'npgsql licence');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('the .NET bundle package', () => {
  it('regression: carries our LICENSE and every upstream text byte for byte, listed in files and the README', () => {
    write(`${OUT}/licenses/from-an-earlier-pack.txt`, 'stale');
    pack();
    const texts: Record<string, string> = {
      [`npgsql-${NPGSQL}-LICENSE.txt`]: 'npgsql licence',
      [`roslyn-${ROSLYN}-LICENSE.txt`]: readFileSync(join(packageDir, 'dotnet-host/licenses/roslyn-LICENSE.txt'), 'utf8'),
      [`roslyn-${ROSLYN}-ThirdPartyNotices.rtf`]: 'roslyn notices',
    };
    // regression: dotnet.native.js holds Emscripten's JavaScript runtime, and no text named it.
    for (const version of Object.values(EMSCRIPTEN)) texts[`emscripten-${version}-LICENSE.txt`] = readFileSync(join(packageDir, 'dotnet-host/licenses/emscripten-LICENSE.txt'), 'utf8');
    for (const version of Object.values(RUNTIMES)) {
      texts[`dotnet-runtime-${version}-LICENSE.txt`] = `runtime licence ${version}\r\n`;
      texts[`dotnet-runtime-${version}-THIRD-PARTY-NOTICES.txt`] = `runtime notices ${version}`;
      texts[`aspnetcore-${version}-LICENSE.txt`] = `aspnetcore licence ${version}`;
      texts[`aspnetcore-${version}-THIRD-PARTY-NOTICES.txt`] = `aspnetcore notices ${version}`;
    }
    expect(Object.fromEntries(readdirSync(at(`${OUT}/licenses`)).map((name) => [name, read(`${OUT}/licenses/${name}`)]))).toEqual(texts);
    expect(read(`${OUT}/LICENSE`)).toBe(readFileSync(join(packageDir, 'LICENSE'), 'utf8'));
    expect(JSON.parse(read(`${OUT}/package.json`)).files).toEqual(expect.arrayContaining(['LICENSE', 'licenses']));
    for (const name of Object.keys(texts)) expect(read(`${OUT}/README.md`)).toContain(`licenses/${name}`);
  });

  it.each([
    ['nuget/microsoft.aspnetcore.app.ref/11.0.1/THIRD-PARTY-NOTICES.TXT', /ASP\.NET Core 11\.0\.1: no THIRD-PARTY-NOTICES\.txt/],
    ['browser/dotnet-host/.work', /No Npgsql .* clone/],
  ])('regression: refuses to pack without %s', (missing, message) => {
    rmSync(at(missing), { recursive: true });
    expect(pack).toThrow(message);
  });

  it('regression: refuses a Roslyn or Emscripten version the kept text was not compared with', () => {
    // regression: the kept Roslyn text was written under whatever version the lock file named.
    writeEmscripten('11.0.1', '99.0.0');
    expect(pack).toThrow(/compared with emscripten .* and the bundle has 99\.0\.0/);
    writeEmscripten('11.0.1', '6.0.3');
    write('nuget/microsoft.codeanalysis.csharp/99.0.0/ThirdPartyNotices.rtf', 'roslyn notices');
    writeRoslynLock('99.0.0');
    expect(pack).toThrow(/compared with roslyn .* and the bundle has 99\.0\.0/);
  });

  it('regression: the package check names each missing text, instead of counting files', () => {
    pack();
    const pins = { runtimes: RUNTIMES, lock: JSON.parse(read('browser/dotnet-host/packages.lock.json')), npgsql: DOTNET_BUNDLE.packages['npgsql']!, nugetRoot: at('nuget') };
    const packed = ['LICENSE', ...readdirSync(at(`${OUT}/licenses`)).map((name) => `licenses/${name}`)];
    expect(missingTexts(packed, pins)).toEqual([]);
    for (const name of [`licenses/roslyn-${ROSLYN}-LICENSE.txt`, 'licenses/aspnetcore-11.0.1-LICENSE.txt', 'LICENSE']) {
      // As many files as before, one of them another.
      expect(missingTexts(packed.map((path) => (path === name ? 'licenses/other.txt' : path)), pins)).toEqual([name]);
    }
    // regression: any Emscripten text counted, so losing one of the two went unseen.
    for (const version of Object.values(EMSCRIPTEN)) {
      const name = `licenses/emscripten-${version}-LICENSE.txt`;
      expect(missingTexts(packed.filter((path) => path !== name), pins)).toEqual([name]);
    }
  });

  it('regression: the kept Emscripten licence is the upstream text', () => {
    // Tags 3.1.56 and 6.0.3 of emscripten-core/emscripten have the same LICENSE.
    const text = readFileSync(join(packageDir, 'dotnet-host/licenses/emscripten-LICENSE.txt'), 'utf8').replaceAll('\r\n', '\n');
    expect(createHash('sha256').update(text).digest('hex')).toBe('620a78084fc7ca97c0b5dea9abf891f3ffcadfdbf305276f099c9c4e12fc1d86');
  });

  it('regression: a release packs and checks the .NET bundle before it publishes anything', () => {
    // regression: core and browser were on npm and the tag was pushed before the .NET licence check ran.
    const workflow = readFileSync(join(packageDir, '../../.github/workflows/release.yml'), 'utf8').replaceAll('\r\n', '\n');
    const job = (name: string) => new RegExp(`^  ${name}:\\n((?:    .*\\n|\\s*\\n|  #.*\\n)*)`, 'm').exec(workflow)![1]!;
    expect(job('dotnet-gate')).toContain('pnpm check:dotnet-package');
    expect(job('dotnet-gate')).not.toContain('npm publish');
    expect(job('publish')).toMatch(/^    needs: \[detect, dotnet-gate\]$/m);
    expect(job('publish-dotnet-runtime')).toContain("needs.dotnet-gate.result != 'failure'");
    // `always()` would publish after a failed gate: without a status function a job needs all its `needs` to succeed.
    expect(/^    if: (.*)$/m.exec(job('publish'))![1]).toBe("${{ needs.detect.outputs.publish == 'true' }}");
    // The bytes that ship are checked after they are packed and before npm gets them.
    const steps = ['pack-dotnet-runtime.mjs --package release-src', 'check-dotnet-package.mjs --package release-src', 'npm publish release-src'].map((step) => job('publish-dotnet-runtime').indexOf(step));
    expect(steps[0]).toBeGreaterThan(0);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
  });

  it.each([
    ['a due release with a passed gate', 'success', 'true', 'success', 'success', true],
    ['nothing due', 'success', 'false', 'skipped', 'skipped', true],
    ['a backfill', 'skipped', '', 'skipped', 'skipped', true],
    ['a failed gate', 'success', 'true', 'failure', 'skipped', false],
    ['a cancelled gate', 'success', 'true', 'cancelled', 'skipped', false],
    ['a cancelled gate with nothing due', 'success', 'false', 'cancelled', 'skipped', false],
    ['a skipped gate with a release due', 'success', 'true', 'skipped', 'skipped', false],
    ['a failed publish', 'success', 'true', 'success', 'failure', false],
  ])('regression: the .NET bundle after %s', (_case, detect, due, gate, publish, runs) => {
    // regression: a skipped gate let the bundle out although a release was due.
    const workflow = readFileSync(join(packageDir, '../../.github/workflows/release.yml'), 'utf8');
    const [, condition] = /always\(\) && (.*) \}\}/.exec(workflow.slice(workflow.indexOf('  publish-dotnet-runtime:')))!;
    const results: Record<string, string> = { detect, 'dotnet-gate': gate, publish };
    const met = condition!.replace(/needs\.([\w-]+)\.result/g, (_, job: string) => JSON.stringify(results[job])).replaceAll('needs.detect.outputs.publish', JSON.stringify(due));
    expect(met).toMatch(/^[\s"'()=!&|\w-]+$/);
    expect(Function(`return ${met}`)()).toBe(runs);
  });

  it('regression: the kept Roslyn licence is the text of the version the host references', () => {
    // A new Roslyn: compare dotnet-host/licenses/roslyn-LICENSE.txt with License.txt at the package's source commit, then change ROSLYN.
    const lock = JSON.parse(readFileSync(join(packageDir, 'dotnet-host/packages.lock.json'), 'utf8')).dependencies;
    for (const framework of DOTNET_BUNDLE.frameworks) expect(lock[framework]['Microsoft.CodeAnalysis.CSharp'].resolved).toBe(ROSLYN);
    const text = readFileSync(join(packageDir, 'dotnet-host/licenses/roslyn-LICENSE.txt'), 'utf8').replaceAll('\r\n', '\n');
    expect(createHash('sha256').update(text).digest('hex')).toBe('ae48df11a335dc1a615f4f938b69cba73bcf4485c4f97af49b38efb0f216353b');
  });
});
