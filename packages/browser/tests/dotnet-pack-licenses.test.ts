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
import { DOTNET_BUNDLE, bundleDirOf } from '../src/runtimes/dotnet/dotnetBundle.js';

const packageDir = fileURLToPath(new URL('..', import.meta.url));
const RUNTIMES: Record<string, string> = { 'net10.0': '10.0.16', 'net11.0': '11.0.1' };
const ROSLYN = '5.12.0';
const NPGSQL = DOTNET_BUNDLE.packages['npgsql']!.version;
const OUT = 'browser/dotnet-host/out';

let root: string;
const at = (path: string) => join(root, path);
const write = (path: string, text: string) => {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), text);
};
const read = (path: string) => readFileSync(at(path), 'utf8');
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
  }
  write(`nuget/microsoft.codeanalysis.csharp/${ROSLYN}/ThirdPartyNotices.rtf`, 'roslyn notices');
  write('browser/dotnet-host/packages.lock.json', JSON.stringify({ dependencies: Object.fromEntries(DOTNET_BUNDLE.frameworks.map((framework) => [framework, { 'Microsoft.CodeAnalysis.CSharp': { resolved: ROSLYN } }])) }));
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

  it('regression: the kept Roslyn licence is the text of the version the host references', () => {
    // A new Roslyn: compare dotnet-host/licenses/roslyn-LICENSE.txt with License.txt at the package's source commit, then change ROSLYN.
    const lock = JSON.parse(readFileSync(join(packageDir, 'dotnet-host/packages.lock.json'), 'utf8')).dependencies;
    for (const framework of DOTNET_BUNDLE.frameworks) expect(lock[framework]['Microsoft.CodeAnalysis.CSharp'].resolved).toBe(ROSLYN);
    const text = readFileSync(join(packageDir, 'dotnet-host/licenses/roslyn-LICENSE.txt'), 'utf8').replaceAll('\r\n', '\n');
    expect(createHash('sha256').update(text).digest('hex')).toBe('ae48df11a335dc1a615f4f938b69cba73bcf4485c4f97af49b38efb0f216353b');
  });
});
