// The licence texts the .NET runtime bundle's npm package carries (pack-dotnet-runtime.mjs): ours as LICENSE, and
// one file per upstream text in licenses/, copied byte for byte from what the bundle was built from — the NuGet
// packages at the versions the build used and the Npgsql clone at its pinned commit — so they cannot drift from it.
// Two texts are in none of those: dotnet-host/licenses keeps them, each for the versions it was compared with.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The directory of the package the upstream texts are written to. */
export const LICENSES_DIR = 'licenses';

const KEPT_DIR = join(packageDir, 'dotnet-host', 'licenses');
const RUNTIME_PACK = 'microsoft.netcore.app.runtime.mono.browser-wasm';

/** Where the build restored its NuGet packages. */
export const NUGET_ROOT = process.env.NUGET_PACKAGES ?? join(homedir(), '.nuget', 'packages');

/** One runtime pack per framework: `file` is looked up without regard to case (the packs spell it differently). */
const RUNTIME_TEXTS = [
  { component: 'Mono and the .NET libraries', slug: 'dotnet-runtime', pack: RUNTIME_PACK },
  { component: 'ASP.NET Core', slug: 'aspnetcore', pack: 'microsoft.aspnetcore.app.ref' },
].flatMap((source) => [
  { ...source, file: 'LICENSE.txt' },
  { ...source, file: 'THIRD-PARTY-NOTICES.txt' },
]);

const ROSLYN = 'Microsoft.CodeAnalysis.CSharp';

/**
 * The texts dotnet-host/licenses keeps → the versions each was compared with in the upstream repository. For a new
 * version: compare the text at its source commit (Roslyn: the package's nuspec names it; Emscripten: the tag), then add it.
 */
export const KEPT_TEXTS = {
  roslyn: { file: 'roslyn-LICENSE.txt', versions: ['5.12.0'] },
  emscripten: { file: 'emscripten-LICENSE.txt', versions: ['3.1.56', '6.0.3'] },
};

/** The file of a kept text; throws for a version it was not compared with. */
function keptText(slug, version) {
  const { file, versions } = KEPT_TEXTS[slug];
  if (!versions.includes(version)) throw new Error(`dotnet-host/licenses/${file} was compared with ${slug} ${versions.join(', ')}, and the bundle has ${version}: compare it, then add the version to KEPT_TEXTS (scripts/lib/dotnetLicenses.mjs).`);
  return file;
}

/** The Emscripten that built the runtime pack of `version`: its JavaScript runtime is in the pack's dotnet.native.js. */
export function emscriptenVersion(nugetRoot, version) {
  const props = join(nugetRoot, RUNTIME_PACK, version, 'runtimes/browser-wasm/native/src/wasm-props.json');
  const items = existsSync(props) ? JSON.parse(readFileSync(props, 'utf8')).items : {};
  const emscripten = items.EmccProperties?.find(({ identity }) => identity === 'RuntimeEmccVersion')?.value;
  if (!emscripten) throw new Error(`${props} names no RuntimeEmccVersion.`);
  return emscripten;
}

/**
 * Every upstream text of a bundle: `{ component, name, source }`, `name` being the file in {@link LICENSES_DIR}.
 * `runtimeVersions`: framework → the runtime version its manifest names; `hostDir`: the built checkout's dotnet-host/.
 */
export function upstreamTexts({ runtimeVersions, hostDir, nugetRoot, npgsql }) {
  const lock = JSON.parse(readFileSync(join(hostDir, 'packages.lock.json'), 'utf8')).dependencies;
  const texts = [];
  const add = (component, name, dir, file) => {
    const found = existsSync(dir) ? readdirSync(dir).find((entry) => entry.toLowerCase() === file.toLowerCase()) : undefined;
    if (!found) throw new Error(`${component}: no ${file} in ${dir}; the package cannot ship without it.`);
    if (!texts.some((text) => text.name === name)) texts.push({ component, name, source: join(dir, found) });
  };
  for (const [framework, version] of Object.entries(runtimeVersions)) {
    for (const { component, slug, pack, file } of RUNTIME_TEXTS) add(`${component} ${version}`, `${slug}-${version}-${file}`, join(nugetRoot, pack, version), file);
    const roslyn = lock[framework]?.[ROSLYN]?.resolved;
    if (!roslyn) throw new Error(`packages.lock.json names no ${ROSLYN} for ${framework}.`);
    // The package has no plain licence file, only this notice; the repository's own text is kept in dotnet-host/licenses.
    add(`Roslyn ${roslyn}`, `roslyn-${roslyn}-ThirdPartyNotices.rtf`, join(nugetRoot, ROSLYN.toLowerCase(), roslyn), 'ThirdPartyNotices.rtf');
    add(`Roslyn ${roslyn}`, `roslyn-${roslyn}-LICENSE.txt`, KEPT_DIR, keptText('roslyn', roslyn));
    const emscripten = emscriptenVersion(nugetRoot, version);
    add(`Emscripten ${emscripten} (in dotnet.native.js)`, `emscripten-${emscripten}-LICENSE.txt`, KEPT_DIR, keptText('emscripten', emscripten));
  }
  const work = join(hostDir, '.work');
  const clone = existsSync(work) ? readdirSync(work).find((entry) => entry.startsWith(`npgsql-${npgsql.version}-`)) : undefined;
  if (!clone) throw new Error(`No Npgsql ${npgsql.version} clone in ${work}: build the bundle first (pnpm build:dotnet).`);
  add(`Npgsql ${npgsql.version} (patched)`, `npgsql-${npgsql.version}-LICENSE.txt`, join(work, clone), 'LICENSE');
  return texts;
}

/**
 * What a packed .NET bundle lacks. `files`: the paths npm packs. The names come from the pins (runtimes.json,
 * packages.lock.json, dotnetBundle.ts) and the runtime packs they name (`nugetRoot`), not from the pack script, so a
 * text it stopped writing is missing here.
 */
export function missingTexts(files, { runtimes, lock, npgsql, nugetRoot }) {
  const expected = ['LICENSE', `${LICENSES_DIR}/npgsql-${npgsql.version}-LICENSE.txt`];
  for (const [framework, version] of Object.entries(runtimes)) {
    for (const { slug, file } of RUNTIME_TEXTS) expected.push(`${LICENSES_DIR}/${slug}-${version}-${file}`);
    const roslyn = lock.dependencies[framework][ROSLYN].resolved;
    expected.push(`${LICENSES_DIR}/roslyn-${roslyn}-LICENSE.txt`, `${LICENSES_DIR}/roslyn-${roslyn}-ThirdPartyNotices.rtf`);
    expected.push(`${LICENSES_DIR}/emscripten-${emscriptenVersion(nugetRoot, version)}-LICENSE.txt`);
  }
  return [...new Set(expected)].filter((name) => !files.includes(name));
}

/** Write LICENSE (`ownLicense`: its path) and every upstream text into the package at `out`; an earlier pack's are replaced. */
export function writeLicenses(out, ownLicense, texts) {
  const dir = join(out, LICENSES_DIR);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  copyFileSync(ownLicense, join(out, 'LICENSE'));
  for (const { name, source } of texts) copyFileSync(source, join(dir, name));
}
