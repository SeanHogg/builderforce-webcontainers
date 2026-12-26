// The third-party notices of this package: its workers and the launcher page are bundles with npm packages inside, and
// their licences ask for the copyright notice and the licence text in every copy. What is inside comes from esbuild's
// metafiles, never from a list; build-notices.mjs writes the file after both bundling scripts have recorded theirs.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const NOTICES_FILE = 'THIRD_PARTY_NOTICES';
const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
/** Where each bundling script leaves the files it bundled (gitignored, not published). */
const RECORDS = join(packageDir, '.bundled');
/** The scripts that must have recorded: a missing one would shorten the notices unseen. */
export const BUNDLERS = ['launcher', 'workers'];

/** Licences whose only condition for us is that their text and copyright notice go with the code. Ask before adding one. */
const ACCEPTED = ['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', '0BSD'];

/** Packages published without their licence file → the text of their repository, for the one version it was taken at. */
export const SUPPLIED = {
  'drizzle-orm': { version: '0.45.4', file: 'drizzle-orm-LICENSE.txt', url: 'https://github.com/drizzle-team/drizzle-orm/blob/0.45.4/LICENSE' },
};

/** What a package carries inside without its licence file saying so, for the one version it was read in. */
export const CONTAINED = {
  // Its browser build starts with Go's wasm_exec.js; esbuild.wasm names the Go version it was compiled with.
  'esbuild-wasm': { version: '0.24.2', label: 'Go 1.23.1', file: 'go-LICENSE.txt', url: 'https://github.com/golang/go/blob/go1.23.1/LICENSE' },
};

/** Code that lies in src/ with its own licence files. */
export const VENDORED = [
  { name: 'vado', url: 'https://github.com/vaishnav-mk/vado', dir: 'src/database/valkey/vendor', files: ['LICENSE-vado', 'NOTICE-vado', 'LICENSE-valkey'] },
];

/** The package's own licence. A NOTICE or a list of others' licences goes in as well, but is none. */
const LICENCE_FILE = /^(licen[cs]e|copying)(?!.*(notice|third.?party))/i;
const NOTICE_FILE = /^(licen[cs]e|copying|notice|third.?party)/i;
const RULE = '-'.repeat(78);
const readText = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n').replace(/^(?:[ \t]*\n)+|\s+$/g, '');
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const isOwn = (name) => name?.startsWith('@seanhogg/') ?? false;
const manifestOf = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));

/** Whether `path` is `root` or lies in it. */
function isInside(path, root) {
  const from = relative(root, path);
  return !isAbsolute(from) && !/^\.\.($|[\\/])/.test(from);
}

/**
 * The folder of the npm package, or of the linked package, a file is from; `null` for the source of `root`, and
 * `undefined` for a file outside it that no package.json claims. For a file of ours nothing above `root` is read.
 */
function packageDirOf(file, root) {
  const installed = /^.*node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(file.replaceAll('\\', '/'))?.[0];
  if (installed) return installed;
  const ours = isInside(file, root);
  for (let dir = dirname(file); !ours || relative(root, dir) !== ''; dir = dirname(dir)) {
    if (existsSync(join(dir, 'package.json'))) return dir;
    if (dirname(dir) === dir) return undefined;
  }
  return null;
}

/** Whether the source map beside `file` names only sources of the package in `dir`. */
function isOwnSource(file, dir) {
  if (!existsSync(`${file}.map`)) return false;
  const { sources, sourceRoot } = JSON.parse(readFileSync(`${file}.map`, 'utf8'));
  return sources.length > 0 && sources.every((source) => {
    const path = relative(dir, resolve(dirname(file), sourceRoot ?? '', source)).replaceAll('\\', '/');
    return !/^\.\.\/|^[a-z]:|^\/|(^|\/)node_modules\/|(^|\/)vendor\//i.test(path);
  });
}

/** A package of ours: the notices it carries, else its source maps have to show that the bundled files are our own source. */
function ownSection(dir, files) {
  const { name, version } = manifestOf(dir);
  const label = `${name} ${version}`;
  if (existsSync(join(dir, NOTICES_FILE))) {
    const text = readText(join(dir, NOTICES_FILE));
    return text ? { section: { label, lines: [`${label}: the notices of what it contains`], texts: [text] } } : { problem: `${label}: its ${NOTICES_FILE} is empty` };
  }
  const unproven = files.filter((file) => !isOwnSource(file, dir));
  return unproven.length === 0 ? {} : { problem: `${label} carries no ${NOTICES_FILE}, and no source map shows that these are our own source: ${unproven.map((file) => relative(dir, file).replaceAll('\\', '/')).join(', ')}` };
}

/** Keep the files `bundler` put into its outputs, for {@link recordedFiles}. */
export function recordBundles(bundler, metafiles, dir = RECORDS) {
  const inputs = metafiles.flatMap(({ outputs }) => Object.values(outputs)).flatMap((output) => Object.entries(output.inputs));
  // esbuild writes `(disabled):<file>` for a module a package's `browser` field switches off: nothing of it is bundled.
  const files = new Set(inputs.filter(([file, { bytesInOutput }]) => bytesInOutput > 0 && !file.startsWith('(disabled):')).map(([file]) => resolve(file)));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${bundler}.json`), JSON.stringify([...files].sort(byText)));
}

/** Everything that was recorded; the records go, so a later build cannot read old ones. */
export function recordedFiles(dir = RECORDS) {
  const files = BUNDLERS.flatMap((bundler) => JSON.parse(readFileSync(join(dir, `${bundler}.json`), 'utf8')));
  rmSync(dir, { recursive: true, force: true });
  return [...new Set(files)];
}

/** One npm package's section, or the reason it has none. */
function packageSection(dir, { supplied, texts }) {
  const { name, version, license, repository } = manifestOf(dir);
  const label = `${name} ${version}`;
  const names = readdirSync(dir).filter((file) => NOTICE_FILE.test(file) && !/\.[cm]?[jt]s$/.test(file)).sort(byText);
  const section = { label, lines: [`${label}: ${(repository?.url ?? repository ?? `https://www.npmjs.com/package/${name}`).replace(/^git\+/, '').replace(/\.git$/, '')}`], texts: names.map((file) => readText(join(dir, file))).filter(Boolean) };
  if (!ACCEPTED.includes(license)) return { problem: `${label} declares ${JSON.stringify(license)}, which nobody accepted (ACCEPTED in scripts/lib/thirdPartyNotices.mjs)` };
  if (names.some((file) => LICENCE_FILE.test(file) && readText(join(dir, file)))) return { section };
  const entry = supplied[name];
  if (entry?.version !== version) return { problem: `${label} carries no licence file${entry ? `, and SUPPLIED has the text of ${entry.version}: compare it again` : ': add its upstream text to SUPPLIED in scripts/lib/thirdPartyNotices.mjs'}` };
  section.lines.push(`  The package has no licence file. This is ${entry.url}`);
  section.texts.push(readText(join(texts, entry.file)));
  return { section };
}

/** The sections of what the bundled npm packages carry inside, by the CONTAINED table. */
function containedSections(dirs, { contained, texts }) {
  return dirs.map(manifestOf).filter(({ name }) => Object.hasOwn(contained, name)).map(({ name, version }) => {
    const { version: read, label, file, url } = contained[name];
    if (read !== version) return { problem: `${name} is ${version}; CONTAINED in scripts/lib/thirdPartyNotices.mjs says what ${read} carries inside: look again` };
    return { section: { label, lines: [`${label}: ${url}`, `  Inside ${name} ${version}.`], texts: [readText(join(texts, file))] } };
  });
}

/**
 * The notices of the bundled `files` (absolute paths). Throws naming every package without a usable licence. A text
 * several packages carry stands once, under the list of those packages.
 */
export function noticesText(files, { root = packageDir, supplied = SUPPLIED, contained = CONTAINED, vendored = VENDORED, texts = join(packageDir, 'scripts/licenses') } = {}) {
  const byDir = Map.groupBy(files, (file) => packageDirOf(file, root));
  const unclaimed = byDir.get(undefined) ?? [];
  byDir.delete(null);
  byDir.delete(undefined);
  const own = [...byDir].filter(([dir]) => isOwn(manifestOf(dir).name));
  const others = [...byDir.keys()].filter((dir) => !own.some(([other]) => other === dir));
  const dirs = others.filter((dir) => /(^|\/)node_modules\//.test(dir.replaceAll('\\', '/')));
  const linked = others.filter((dir) => !dirs.includes(dir));
  const results = [
    ...unclaimed.map((file) => ({ problem: `${file} is bundled from outside ${root}, and no package.json says what it is: read whose it is` })),
    ...linked.map((dir) => ({ problem: `${manifestOf(dir).name ?? dir} is bundled from ${dir}, which is no installed package and not one of ours: read what it is` })),
    ...dirs.map((dir) => packageSection(dir, { supplied, texts })),
    ...containedSections(dirs, { contained, texts }),
    ...own.map(([dir, bundled]) => ownSection(dir, bundled)),
  ];
  const problems = results.flatMap(({ problem }) => problem ?? []);
  if (problems.length > 0) throw new Error(`${NOTICES_FILE}:\n  ${problems.sort().join('\n  ')}`);
  const sections = [
    ...results.flatMap(({ section }) => section ?? []),
    ...vendored.map(({ name, url, dir, files: own }) => ({ label: name, lines: [`${name}: ${url}`, `  In ${dir}, and in the process worker.`], texts: own.map((file) => readText(join(root, dir, file))) })),
  ].sort((a, b) => byText(a.label, b.label));
  const byLicence = new Map();
  for (const section of sections) for (const text of section.texts) byLicence.set(text, [...(byLicence.get(text) ?? []), section]);
  const intro = 'Third-party notices\n===================\n\nThe workers and the launcher page of @seanhogg/builderforce-webcontainers (dist/) contain the software below. Each part\nkeeps its own copyright notice and licence, reproduced here in full. Our own licence is in LICENSE.';
  const parts = [...byLicence].map(([text, users]) => `${RULE}\n${[...new Set(users.map(({ label }) => label))].join(', ')}\n${RULE}\n\n${users.flatMap(({ lines }) => lines).join('\n')}\n\n${text}`);
  return `${[intro, ...parts].join('\n\n\n')}\n`;
}
