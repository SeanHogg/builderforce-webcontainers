// The third-party notices of this package: its workers and the launcher page are bundles with npm packages inside, and
// their licences ask for the copyright notice and the licence text in every copy. What is inside comes from esbuild's
// metafiles, never from a list; build-notices.mjs writes the file after both bundling scripts have recorded theirs.
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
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

/** Code that lies in src/ with its own licence files. */
export const VENDORED = [
  { name: 'vado', url: 'https://github.com/vaishnav-mk/vado', dir: 'src/database/valkey/vendor', files: ['LICENSE-vado', 'NOTICE-vado', 'LICENSE-valkey'] },
];

const LICENCE_FILE = /^(licen[cs]e|copying|notice|third.?party)/i;
const RULE = '-'.repeat(78);
const readText = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n').replace(/^(?:[ \t]*\n)+|\s+$/g, '');
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The folder of the npm package a file is from, `null` for our own source. */
function packageDirOf(file) {
  return /^.*node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(file.replaceAll('\\', '/'))?.[0] ?? null;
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
  const { name, version, license, repository } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const label = `${name} ${version}`;
  const names = readdirSync(dir).filter((file) => LICENCE_FILE.test(file) && !/\.[cm]?[jt]s$/.test(file)).sort(byText);
  const section = { label, lines: [`${label}: ${(repository?.url ?? repository ?? `https://www.npmjs.com/package/${name}`).replace(/^git\+/, '').replace(/\.git$/, '')}`], texts: names.map((file) => readText(join(dir, file))).filter(Boolean) };
  if (!ACCEPTED.includes(license)) return { problem: `${label} declares ${JSON.stringify(license)}, which nobody accepted (ACCEPTED in scripts/lib/thirdPartyNotices.mjs)` };
  if (section.texts.length > 0) return { section };
  const entry = supplied[name];
  if (entry?.version !== version) return { problem: `${label} carries no licence file${entry ? `, and SUPPLIED has the text of ${entry.version}: compare it again` : ': add its upstream text to SUPPLIED in scripts/lib/thirdPartyNotices.mjs'}` };
  section.lines.push(`  The package has no licence file. This is ${entry.url}`);
  section.texts.push(readText(join(texts, entry.file)));
  return { section };
}

/**
 * The notices of the bundled `files` (absolute paths). Throws naming every package without a usable licence. A text
 * several packages carry stands once, under the list of those packages.
 */
export function noticesText(files, { root = packageDir, supplied = SUPPLIED, vendored = VENDORED, texts = join(packageDir, 'scripts/licenses') } = {}) {
  const dirs = [...new Set(files.map(packageDirOf).filter((dir) => dir !== null && !/\/node_modules\/@seanhogg\//.test(dir)))];
  const results = dirs.map((dir) => packageSection(dir, { supplied, texts }));
  const problems = results.flatMap(({ problem }) => problem ?? []);
  if (problems.length > 0) throw new Error(`${NOTICES_FILE}:\n  ${problems.sort().join('\n  ')}`);
  const sections = [
    ...results.map(({ section }) => section),
    ...vendored.map(({ name, url, dir, files: own }) => ({ label: name, lines: [`${name}: ${url}`, `  In ${dir}, and in the process worker.`], texts: own.map((file) => readText(join(root, dir, file))) })),
  ].sort((a, b) => byText(a.label, b.label));
  const byLicence = new Map();
  for (const section of sections) for (const text of section.texts) byLicence.set(text, [...(byLicence.get(text) ?? []), section]);
  const intro = 'Third-party notices\n===================\n\nThe workers and the launcher page of @seanhogg/builderforce-webcontainers (dist/) contain the software below. Each part\nkeeps its own copyright notice and licence, reproduced here in full. Our own licence is in LICENSE.';
  const parts = [...byLicence].map(([text, users]) => `${RULE}\n${[...new Set(users.map(({ label }) => label))].join(', ')}\n${RULE}\n\n${users.flatMap(({ lines }) => lines).join('\n')}\n\n${text}`);
  return `${[intro, ...parts].join('\n\n\n')}\n`;
}
