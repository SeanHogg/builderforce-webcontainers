// The licence texts the .NET runtime bundle's npm package carries (pack-dotnet-runtime.mjs): ours as LICENSE, and
// one file per upstream text in licenses/, copied byte for byte from what the bundle was built from — the NuGet
// packages at the versions the build used and the Npgsql clone at its pinned commit — so they cannot drift from it.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The directory of the package the upstream texts are written to. */
export const LICENSES_DIR = 'licenses';

/** One runtime pack per framework: `file` is looked up without regard to case (the packs spell it differently). */
const RUNTIME_TEXTS = [
  { component: 'Mono and the .NET libraries', slug: 'dotnet-runtime', pack: 'microsoft.netcore.app.runtime.mono.browser-wasm' },
  { component: 'ASP.NET Core', slug: 'aspnetcore', pack: 'microsoft.aspnetcore.app.ref' },
].flatMap((source) => [
  { ...source, file: 'LICENSE.txt' },
  { ...source, file: 'THIRD-PARTY-NOTICES.txt' },
]);

const ROSLYN = 'Microsoft.CodeAnalysis.CSharp';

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
    add(`Roslyn ${roslyn}`, `roslyn-${roslyn}-LICENSE.txt`, join(packageDir, 'dotnet-host', 'licenses'), 'roslyn-LICENSE.txt');
  }
  const work = join(hostDir, '.work');
  const clone = existsSync(work) ? readdirSync(work).find((entry) => entry.startsWith(`npgsql-${npgsql.version}-`)) : undefined;
  if (!clone) throw new Error(`No Npgsql ${npgsql.version} clone in ${work}: build the bundle first (pnpm build:dotnet).`);
  add(`Npgsql ${npgsql.version} (patched)`, `npgsql-${npgsql.version}-LICENSE.txt`, join(work, clone), 'LICENSE');
  return texts;
}

/** Write LICENSE (`ownLicense`: its path) and every upstream text into the package at `out`; an earlier pack's are replaced. */
export function writeLicenses(out, ownLicense, texts) {
  const dir = join(out, LICENSES_DIR);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  copyFileSync(ownLicense, join(out, 'LICENSE'));
  for (const { name, source } of texts) copyFileSync(source, join(dir, name));
}
