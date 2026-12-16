// Build the .NET runtime bundle (PRD 31 §W9 phase 6c) — a URL artifact the host serves and passes as
// the .NET process Worker's `dotnet.bundleUrl`; never part of the npm package. Needs the .NET SDK pinned by
// dotnet-host/global.json (the .NET 11 SDK, which builds both frameworks), the ASP.NET Core runtimes
// dotnet-host/runtimes.json names (10.0.x and 11.0.x, installed beside it) and git. Run from packages/browser:
//
//   node scripts/build-dotnet-runtime.mjs [--out dotnet-host/out] [--work dotnet-host/.work]
//
// `--out` and `--work` must be inside dotnet-host/ (both are emptied and rewritten).
//
// 1. Npgsql (DOTNET_BUNDLE.packages.npgsql) is fetched at its pinned commit (checked with `git rev-parse
//    HEAD`), patched for browser-wasm (dotnet-host/patches/npgsql-browser.patch) and built with the pinned
//    SDK. A cached clone is reused only when its marker names the same commit, patch and SDK pin.
// Steps 2-4 run once per framework (net10.0, net11.0), each into its own bundle (see 4):
// 2. The host program (dotnet-host/) is built for browser-wasm with it (`-f <framework>`), its NuGet packages restored in
//    locked mode (dotnet-host/packages.lock.json): Mono, the host, ASP.NET Core, Roslyn and Npgsql land in
//    <out>/_framework (net11.0: <out>/net11.0/_framework) (dotnet.js is the entry; it embeds Mono's boot config with every asset's SRI hash).
// 3. Reference assemblies for in-browser builds are packed, one file per group, into refs/<group>.bin beside it:
//    `netcore` (Microsoft.NETCore.App.Ref), `aspnetcore` (Microsoft.AspNetCore.App.Ref, only the assemblies
//    the bundle can run), and one group per bundled package.
// 4. manifest.json (beside _framework/) describes it all for runtimes/dotnet/dotnetLoader.ts, with every file's SHA-256 and
//    each packed reference's, which the loader verifies before using them.
// net10.0 is the root of <out> itself (manifest.json, _framework/, refs/: exactly the single bundle of before .NET 11, so older
// runtimes load it unchanged); net11.0 is <out>/net11.0/. <out>/frameworks.json maps each framework to its directory.
//
// To change the host's packages or the pinned versions: edit BfwcDotnetHost.csproj / runtimes.json, then in dotnet-host/
//   dotnet restore BfwcDotnetHost.csproj --force-evaluate -p:Configuration=Release -p:NpgsqlDll=<any existing file> \
//     -p:AspNetCore10Version=<runtimes.json net10.0> -p:AspNetCore11Version=<runtimes.json net11.0>
// to rewrite packages.lock.json (Release: the configuration built here; the versions: what this script passes).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOTNET_BUNDLE, bundleDirOf } from '../src/runtimes/dotnet/dotnetBundle.ts';
import { formatBytes } from '../../core/src/formatBytes.ts';

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const hostDir = join(packageDir, 'dotnet-host');

/** A directory option, refused unless strictly inside dotnet-host/ — it is deleted and rewritten. */
const option = (name, fallback) => {
  const at = process.argv.indexOf(name);
  const value = resolve(packageDir, at >= 0 ? process.argv[at + 1] : fallback);
  const inside = relative(hostDir, value);
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw new Error(`${name} ${value} must be a directory inside ${hostDir} (it is emptied and rewritten).`);
  return value;
};
const outRoot = option('--out', 'dotnet-host/out');
const work = option('--work', 'dotnet-host/.work');

// Quiet, telemetry-free CLI output (and parseable `-getProperty` JSON).
const env = { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' };
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: 'inherit', env, ...options });
const read = (command, args, options = {}) => execFileSync(command, args, { encoding: 'utf8', env, ...options }).trim();
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Remove a directory a .NET build used: its build servers (MSBuild nodes, the compiler server) can still hold files open on Windows. */
const removeBuilt = (dir) => {
  if (!existsSync(dir)) return;
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  } catch {
    run('dotnet', ['build-server', 'shutdown'], { cwd: hostDir, stdio: 'ignore' });
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
};

/** The JSON object in a command's output (anything the CLI prints around it — a banner, a notice — is ignored). */
const jsonIn = (text) => {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error(`Expected JSON from dotnet msbuild -getProperty, got:\n${text}`);
  return JSON.parse(text.slice(start, end + 1));
};

// Every dotnet command runs where dotnet-host/global.json pins the SDK.
const globalJson = readFileSync(join(hostDir, 'global.json'), 'utf8');
const sdkVersion = read('dotnet', ['--version'], { cwd: hostDir });
if (Number(sdkVersion.split('.')[0]) < 11) throw new Error(`The .NET 11 SDK is required: it builds both net10.0 and net11.0 (dotnet --version: ${sdkVersion}).`);
// One runtime version per framework (dotnet-host/runtimes.json): the ASP.NET Core shared framework installed on this
// machine, and the packs the host's restore records, for each of the two bundles.
const runtimes = JSON.parse(readFileSync(join(hostDir, 'runtimes.json'), 'utf8'));
if (JSON.stringify(Object.keys(runtimes)) !== JSON.stringify([...DOTNET_BUNDLE.frameworks])) throw new Error(`runtimes.json must name exactly ${DOTNET_BUNDLE.frameworks.join(', ')} (it has ${Object.keys(runtimes).join(', ')}).`);
for (const framework of DOTNET_BUNDLE.frameworks) {
  if (!new RegExp(`^${framework.replace(/^net(\d+)\.0$/, '$1')}\\.\\d+\\.\\d+$`).test(runtimes[framework])) throw new Error(`runtimes.json: ${framework} must be a ${framework.replace(/^net/, '')} runtime version (got ${runtimes[framework]}).`);
}
/** The MSBuild properties that carry runtimes.json into the host project (restore and build alike). */
const runtimeProperties = [`-p:AspNetCore10Version=${runtimes['net10.0']}`, `-p:AspNetCore11Version=${runtimes['net11.0']}`];
const properties = jsonIn(
  read('dotnet', ['msbuild', join(hostDir, 'BfwcDotnetHost.csproj'), '-getProperty:NetCoreTargetingPackRoot', '-getProperty:NETCoreSdkVersion', '-p:NpgsqlDll=unused', ...runtimeProperties], { cwd: hostDir }),
).Properties;
// MSBuild prints JSON only when asked for two or more properties (one prints the bare value): NETCoreSdkVersion is the
// second, and proves the SDK that evaluated the project is the one global.json pins.
if (properties.NETCoreSdkVersion !== sdkVersion) throw new Error(`MSBuild evaluated with SDK ${properties.NETCoreSdkVersion}, but dotnet --version is ${sdkVersion}.`);
const packsRoot = properties.NetCoreTargetingPackRoot;
mkdirSync(work, { recursive: true });

// 1. The patched Npgsql, at its pinned commit.
const npgsql = DOTNET_BUNDLE.packages.npgsql;
const patch = readFileSync(join(hostDir, 'patches', 'npgsql-browser.patch'));
const expectedMarker = JSON.stringify({ commit: npgsql.commit, patch: sha256(patch), globalJson: sha256(globalJson) });
// The clone's directory is named after what it is built from (commit, patch, SDK pin): another input is another
// directory, never a clean-up of a tree an editor's language server may hold open. Older clones are removed when they can be.
const npgsqlDir = join(work, `npgsql-${npgsql.version}-${sha256(expectedMarker).slice(0, 12)}`);
for (const old of readdirSync(work).filter((name) => name.startsWith('npgsql-') && join(work, name) !== npgsqlDir)) {
  try {
    rmSync(join(work, old), { recursive: true, force: true });
  } catch {
    console.warn(`(left ${join(work, old)}: in use)`);
  }
}
const marker = join(npgsqlDir, '.bfwc-build');
if (!existsSync(marker) || readFileSync(marker, 'utf8') !== expectedMarker) {
  // Missing or interrupted: start again from a clean fetch of the commit.
  removeBuilt(npgsqlDir);
  mkdirSync(npgsqlDir, { recursive: true });
  const git = (...args) => run('git', ['-c', 'core.autocrlf=false', ...args], { cwd: npgsqlDir });
  git('init', '--quiet');
  git('remote', 'add', 'origin', npgsql.repository);
  git('fetch', '--quiet', '--depth', '1', 'origin', npgsql.commit);
  git('checkout', '--quiet', '--detach', 'FETCH_HEAD');
  const head = read('git', ['rev-parse', 'HEAD'], { cwd: npgsqlDir });
  if (head !== npgsql.commit) throw new Error(`Npgsql fetched at ${head}, not the pinned ${npgsql.commit}.`);
  git('apply', '--whitespace=nowarn', join(hostDir, 'patches', 'npgsql-browser.patch'));
  // Npgsql's own global.json pins an older SDK (rolling forward to any): build it with ours.
  writeFileSync(join(npgsqlDir, 'global.json'), globalJson);
  writeFileSync(marker, expectedMarker);
}
// Analyzers newer than the commit's may warn where it was clean: warnings stay warnings (TreatWarningsAsErrors
// off), so NuGetAudit stays on and reports — the source generator's build-only Scriban dependency has
// advisories, and nothing of it ships in the bundle.
run('dotnet', ['build', 'src/Npgsql/Npgsql.csproj', '-c', 'Release', '-f', 'net8.0', '-p:DeveloperBuild=True', '-p:TreatWarningsAsErrors=false', '-p:MSBuildTreatWarningsAsErrors=false', '-nologo', '-v:q'], { cwd: npgsqlDir });
const npgsqlDll = join(npgsqlDir, 'src', 'Npgsql', 'bin', 'Release', 'net8.0', 'Npgsql.dll');

/** Build one framework's bundle into its directory of <outRoot> (bundleDirOf) and return its manifest. */
function buildFramework(tfm) {
  const runtimeVersion = runtimes[tfm];
  // net10.0 is the root itself (a plain single bundle, as before .NET 11); the others sit in a directory named for them.
  const out = join(outRoot, bundleDirOf(tfm));
  // 2. The host program for browser-wasm, its packages restored exactly as packages.lock.json records.
  const hostOut = join(work, 'host', tfm);
  removeBuilt(hostOut);
  // `publish`, not `build`: from .NET 11 a build leaves wwwroot/_framework holding only dotnet.js and serves the rest from
  // their source locations through the static-web-assets manifest; publish materialises the whole framework there, for both.
  run('dotnet', ['publish', 'BfwcDotnetHost.csproj', '-c', 'Release', '-f', tfm, '-nologo', '-v:q', '-p:RestoreLockedMode=true', `-p:NpgsqlDll=${npgsqlDll}`, ...runtimeProperties, '-o', hostOut], { cwd: hostDir });
  const framework = join(hostOut, 'wwwroot', '_framework');
  if (!existsSync(join(framework, 'dotnet.js'))) throw new Error(`No dotnet.js in ${framework}: the browser-wasm build did not produce a bundle.`);
  // Mono checks its embedded integrity values before starting any application. A valid
  // bundle manifest cannot compensate for a copied DLL disagreeing with Mono's config.
  const loader = readFileSync(join(framework, 'dotnet.js'), 'utf8');
  const bootJson = loader.match(/\/\*json-start\*\/([\s\S]*?)\/\*json-end\*\//)?.[1];
  if (!bootJson) throw new Error('Missing embedded .NET boot configuration.');
  const { resources } = JSON.parse(bootJson);
  for (const group of Object.values(resources).filter(Array.isArray)) {
    for (const asset of group) {
      const bytes = readFileSync(join(framework, asset.name));
      if (asset.hash && asset.hash !== `sha256-${createHash('sha256').update(bytes).digest('base64')}`) {
        throw new Error(`The .NET boot configuration hash disagrees with ${asset.name}.`);
      }
    }
  }

  mkdirSync(join(out, 'refs'), { recursive: true });
  // Precompressed copies are left out: the server hosting the bundle compresses as it likes.
  cpSync(framework, join(out, '_framework'), { recursive: true, filter: (source) => !/\.(gz|br)$/.test(source) });
  const runnable = new Set(readdirSync(join(out, '_framework')).filter((file) => file.endsWith('.dll')));

  // 3. Reference assemblies, one pack per group.
  // At exactly the framework's pinned runtime version: the SDK's packs directory when it holds it, else the NuGet cache
  // (the host project downloads both reference packs there, see PackageDownload in BfwcDotnetHost.csproj).
  const nugetRoot = process.env.NUGET_PACKAGES ?? join(homedir(), '.nuget', 'packages');
  const refDir = (pack) => {
    const candidates = [join(packsRoot, pack, runtimeVersion), join(nugetRoot, pack.toLowerCase(), runtimeVersion)].map((dir) => join(dir, 'ref', tfm));
    const found = candidates.find((dir) => existsSync(dir));
    if (!found) throw new Error(`No ${pack} ${runtimeVersion} reference assemblies for ${tfm}; looked in ${candidates.join(' and ')}.`);
    return found;
  };
  const dllsIn = (dir) => readdirSync(dir).filter((file) => file.endsWith('.dll')).map((file) => join(dir, file));
  const references = {};
  const pack = (group, files) => {
    const entries = [];
    const chunks = [];
    let offset = 0;
    for (const file of files.sort()) {
      const bytes = readFileSync(file);
      entries.push({ name: basename(file), offset, length: bytes.length, sha256: sha256(bytes) });
      chunks.push(bytes);
      offset += bytes.length;
    }
    writeFileSync(join(out, 'refs', `${group}.bin`), Buffer.concat(chunks));
    references[group] = { pack: `refs/${group}.bin`, files: entries };
  };
  pack('netcore', dllsIn(refDir('Microsoft.NETCore.App.Ref')));
  pack('aspnetcore', dllsIn(refDir('Microsoft.AspNetCore.App.Ref')).filter((file) => runnable.has(basename(file))));
  pack('npgsql', [npgsqlDll]);

  // 4. The manifest, with every file's hash.
  const hashes = {};
  const hashAll = (dir) => {
    for (const file of readdirSync(dir).sort()) {
      if (dir === outRoot && DOTNET_BUNDLE.frameworks.includes(file) && bundleDirOf(file) !== '.') continue; // another framework's bundle, beside this root one
      const path = join(dir, file);
      if (statSync(path).isDirectory()) hashAll(path);
      else hashes[relative(out, path).split('\\').join('/')] = sha256(readFileSync(path));
    }
  };
  hashAll(out);
  const manifest = {
    format: DOTNET_BUNDLE.format,
    sdkVersion,
    runtimeVersion,
    targetFramework: tfm,
    entry: '_framework/dotnet.js',
    assembly: DOTNET_BUNDLE.hostAssembly,
    references,
    packages: {
      npgsql: { name: npgsql.name, version: npgsql.version, references: ['npgsql/Npgsql.dll', 'aspnetcore/Microsoft.Extensions.Logging.Abstractions.dll'] },
    },
    files: hashes,
  };
  writeFileSync(join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

const size = (dir) => readdirSync(dir).reduce((total, file) => total + (statSync(join(dir, file)).isDirectory() ? size(join(dir, file)) : statSync(join(dir, file)).size), 0);
rmSync(outRoot, { recursive: true, force: true });
mkdirSync(outRoot, { recursive: true });
for (const tfm of DOTNET_BUNDLE.frameworks) {
  const built = buildFramework(tfm);
  const dir = join(outRoot, bundleDirOf(tfm));
  console.log(`.NET runtime bundle ${tfm} (SDK ${sdkVersion}, runtime ${built.runtimeVersion}) in ${dir}: ${formatBytes(size(dir))}`);
}
// frameworks.json (dotnetLoader.ts `resolveBundleBase`): framework → its directory relative to the root. The root's own manifest.json is net10.0's, so a runtime that predates the index loads the root as before.
writeFileSync(join(outRoot, DOTNET_BUNDLE.index), `${JSON.stringify({ format: DOTNET_BUNDLE.indexFormat, frameworks: Object.fromEntries(DOTNET_BUNDLE.frameworks.map((framework) => [framework, bundleDirOf(framework)])) }, null, 2)}\n`);
