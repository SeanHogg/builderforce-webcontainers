// Turn a built .NET runtime bundle (scripts/build-dotnet-runtime.mjs) into the npm package each release
// publishes (DOTNET_BUNDLE.npmPackage), at THIS package's exact version: the immutable, versioned source a
// host mirrors (`npm pack <npmPackage>@<version>`) to serve the bundle beside its preview and pass that URL
// as `dotnet.bundleUrl`. npm never accepts a version twice, so a version's bytes never change. Run from
// packages/browser after the build:
//
//   node scripts/pack-dotnet-runtime.mjs [--package <packages/browser dir>] [--out <bundle dir>]
//
// `--package` (default: this script's own packages/browser) names the checkout whose version is packed —
// the release builds an exact tag in a second checkout and packs it with this script; `--out` defaults to
// its dotnet-host/out.
//
// It refuses a bundle whose manifest is not the format the runtime reads, or whose files do not match the
// manifest's hashes (the loader would refuse them anyway — this fails the release instead of a user's
// run), then writes package.json, README.md, our LICENSE and the upstream licence and notice texts
// (lib/dotnetLicenses.mjs) beside manifest.json. `npm publish <out>` ships it.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOTNET_BUNDLE, bundleDirOf } from '../src/runtimes/dotnet/dotnetBundle.ts';
import { LICENSES_DIR, upstreamTexts, writeLicenses } from './lib/dotnetLicenses.mjs';

const option = (name) => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
const ownPackageDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageDir = resolve(option('--package') ?? ownPackageDir);
const out = resolve(packageDir, option('--out') ?? 'dotnet-host/out');
const browser = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));

const indexPath = join(out, DOTNET_BUNDLE.index);
if (!existsSync(indexPath)) throw new Error(`${indexPath} does not exist: build the bundle first (pnpm build:dotnet).`);
const index = JSON.parse(readFileSync(indexPath, 'utf8'));
if (index.format !== DOTNET_BUNDLE.indexFormat) throw new Error(`The bundle index is format ${index.format}; the runtime reads format ${DOTNET_BUNDLE.indexFormat}.`);
const frameworks = Object.keys(index.frameworks ?? {});
if (JSON.stringify(frameworks) !== JSON.stringify([...DOTNET_BUNDLE.frameworks])) throw new Error(`The bundle holds ${frameworks}; the runtime needs ${DOTNET_BUNDLE.frameworks}.`);
for (const framework of frameworks) {
  if (index.frameworks[framework] !== bundleDirOf(framework)) throw new Error(`The bundle index puts ${framework} in ${JSON.stringify(index.frameworks[framework])}; it belongs in ${JSON.stringify(bundleDirOf(framework))}.`);
}

// Each framework's bundle: its own manifest, every listed file present and matching its hash.
const manifests = {};
let fileCount = 0;
for (const framework of frameworks) {
  const dir = join(out, index.frameworks[framework]);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  if (manifest.format !== DOTNET_BUNDLE.format) throw new Error(`The ${framework} bundle is manifest format ${manifest.format}; the runtime reads format ${DOTNET_BUNDLE.format}.`);
  const files = Object.entries(manifest.files ?? {});
  if (files.length === 0) throw new Error(`The ${framework} bundle manifest lists no files.`);
  for (const [path, sha256] of files) {
    if (isAbsolute(path) || path.split(/[\\/]/).some((segment) => segment === '..' || segment === '')) throw new Error(`The ${framework} bundle manifest lists ${path}, which is not a plain relative path.`);
    const file = join(dir, path);
    if (!existsSync(file)) throw new Error(`The ${framework} bundle manifest lists ${path}, which is missing.`);
    if (createHash('sha256').update(readFileSync(file)).digest('hex') !== sha256) throw new Error(`${framework}/${path} does not match the manifest's hash.`);
  }
  manifests[framework] = manifest;
  fileCount += files.length;
}
const sdkVersion = manifests[DOTNET_BUNDLE.targetFramework].sdkVersion;

const texts = upstreamTexts({
  runtimeVersions: Object.fromEntries(frameworks.map((framework) => [framework, manifests[framework].runtimeVersion])),
  hostDir: join(packageDir, 'dotnet-host'),
  nugetRoot: process.env.NUGET_PACKAGES ?? join(homedir(), '.nuget', 'packages'),
  npgsql: DOTNET_BUNDLE.packages.npgsql,
});
writeLicenses(out, join(ownPackageDir, 'LICENSE'), texts);

const pkg = {
  name: DOTNET_BUNDLE.npmPackage,
  version: browser.version,
  description: `The .NET runtime bundle (Mono browser-wasm, SDK ${sdkVersion}) for ${browser.name}@${browser.version}: serve this directory and pass its URL as \`dotnet.bundleUrl\`.`,
  keywords: ['dotnet', 'webassembly', 'browser-wasm', 'builderforce'],
  author: browser.author,
  license: browser.license,
  repository: { ...browser.repository, directory: 'packages/browser/dotnet-host' },
  homepage: browser.homepage,
  bugs: browser.bugs,
  // The root is the net10.0 bundle (manifest.json, _framework/, refs/); frameworks.json indexes it and the other frameworks' directories.
  files: ['manifest.json', DOTNET_BUNDLE.index, '_framework', 'refs', ...frameworks.map(bundleDirOf).filter((dir) => dir !== '.'), 'LICENSE', LICENSES_DIR],
};
writeFileSync(join(out, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
writeFileSync(join(out, 'README.md'), [
  `# ${pkg.name}`,
  '',
  `The .NET runtime bundle for \`${browser.name}@${browser.version}\` — built from the same tag by`,
  '`packages/browser/scripts/build-dotnet-runtime.mjs`. Not a library: a directory to serve.',
  '',
  `- .NET SDK ${sdkVersion}; one bundle per framework: ${frameworks.map((framework) => `${framework} in \`${index.frameworks[framework]}\` (runtime ${manifests[framework].runtimeVersion})`).join(', ')}`,
  `- The root is the net10.0 bundle exactly as before .NET 11 (\`manifest.json\`, \`_framework/\`, \`refs/\`), so a runtime that predates the index loads it unchanged; \`${DOTNET_BUNDLE.index}\` maps each framework to its directory. Each bundle's \`manifest.json\` (format ${DOTNET_BUNDLE.format}) lists every file's SHA-256; the runtime refuses a file that does not match.`,
  '',
  'Serve this directory at the SAME version as the browser package — on the preview origin, since process',
  'Workers load scripts only from their own origin — and pass its URL:',
  '',
  '```ts',
  `startPreviewRuntime({ dotnet: { bundleUrl: 'https://<preview origin>/dotnet/${browser.version}/' } });`,
  '```',
  '',
  `It carries Mono and ASP.NET Core (MIT), Emscripten's JavaScript runtime (MIT), Roslyn (MIT) and a patched Npgsql (PostgreSQL License), each under its own license. Their license and notice texts are in \`${LICENSES_DIR}/\`; keep them, and \`LICENSE\`, with any copy you serve:`,
  '',
  ...texts.map(({ component, name }) => `- ${component}: \`${LICENSES_DIR}/${name}\``),
  '',
].join('\n'));
console.log(`Packed ${pkg.name}@${pkg.version} (${fileCount} files) in ${out}`);
