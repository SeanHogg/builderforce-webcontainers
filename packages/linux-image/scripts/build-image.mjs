/**
 * Builds `image/`: the kernel and BusyBox from pinned Alpine packages, the BIOS files, v86's WebAssembly and
 * `manifest.json` with each boot file's SHA-256. Needs only Node. `--sources` writes the GPL sources to `sources/` too.
 */
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { untar } from '@seanhogg/builderforce-webcontainers-core';
import { writeCpio } from './cpio.mjs';
import { ALPINE, BOOT_FILES, IMAGE_DIR, KERNEL_MODULES, LEGAL_FILES, PACKAGE_DIR, PINNED_DOWNLOADS, sha256 } from './imagePins.mjs';

const EXECUTABLE = 0o755;
const PLAIN = 0o644;

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: download failed with ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}

function checked(name, bytes, expected) {
  if (sha256(bytes) !== expected) throw new Error(`${name}: the SHA-256 does not match the pinned one.`);
  return bytes;
}

async function alpinePackage({ name, version, sha256: expected }) {
  const url = `https://dl-cdn.alpinelinux.org/alpine/${ALPINE.branch}/main/${ALPINE.arch}/${name}-${version}.apk`;
  const bytes = await download(url).catch((error) => {
    throw new Error(`${error.message} If Alpine replaced this version, update the pins in scripts/imagePins.mjs.`);
  });
  return new Map(untar(gunzipSync(checked(url, bytes, expected))).map((entry) => [entry.path, Buffer.from(entry.data)]));
}

function requiredFile(files, matches, what) {
  const path = [...files.keys()].find(matches);
  if (!path) throw new Error(`The Alpine package has no ${what}.`);
  return { path, bytes: files.get(path) };
}

const moduleName = (path) => basename(path).replace(/\.ko(\.gz)?$/, '');

/** Every wanted module with its dependencies, in the order they must load. */
function modulesInLoadOrder(files) {
  const index = requiredFile(files, (path) => path.endsWith('/modules.dep'), 'modules.dep');
  const dependencies = new Map(
    index.bytes.toString('utf8').trim().split('\n').map((line) => {
      const [path, needs] = line.split(':');
      return [path, needs.trim().split(/\s+/).filter(Boolean)];
    }),
  );
  const ordered = new Set();
  for (const wanted of KERNEL_MODULES) {
    const path = [...dependencies.keys()].find((candidate) => moduleName(candidate) === wanted);
    if (!path) throw new Error(`The kernel package has no ${wanted} module.`);
    // modules.dep lists a module's dependencies nearest first, so the last one loads first.
    for (const each of [...dependencies.get(path).toReversed(), path]) ordered.add(each);
  }
  return [...ordered].map((path) => ({ name: moduleName(path), data: gunzipSync(files.get(`${dirname(index.path)}/${path}`)) }));
}

async function initramfs(kernel, busybox) {
  const modules = modulesInLoadOrder(kernel);
  const guest = async (name) => ({ data: await readFile(join(PACKAGE_DIR, 'guest', name)), type: 'file', mode: EXECUTABLE });
  const directories = ['bin', 'dev', 'proc', 'sys', 'run', 'modules', 'mnt', 'newroot', 'volumes'];
  return writeCpio([
    ...directories.map((path) => ({ path, type: 'directory', mode: EXECUTABLE })),
    { path: 'init', ...(await guest('init')) },
    { path: 'bin/enter', ...(await guest('enter')) },
    { path: 'bin/busybox', type: 'file', mode: EXECUTABLE, data: requiredFile(busybox, (path) => path === 'bin/busybox.static', 'BusyBox').bytes },
    { path: 'bin/sh', type: 'symlink', mode: 0o777, data: 'busybox' },
    { path: 'modules/order', type: 'file', mode: PLAIN, data: `${modules.map(({ name }) => name).join('\n')}\n` },
    ...modules.map(({ name, data }) => ({ path: `modules/${name}.ko`, type: 'file', mode: PLAIN, data })),
  ]);
}

async function writeSources() {
  const dir = join(PACKAGE_DIR, 'sources');
  await mkdir(dir, { recursive: true });
  const files = ALPINE.packages.flatMap(({ origin, version, buildFilesCommit, sources }) => [
    ...sources.map((url) => ({ url, name: basename(url) })),
    {
      url: `https://gitlab.alpinelinux.org/alpine/aports/-/archive/${buildFilesCommit}/aports.tar.gz?path=main/${origin}`,
      name: `alpine-${origin}-${version}-build-files.tar.gz`,
    },
  ]);
  await Promise.all(files.map(async ({ url, name }) => writeFile(join(dir, name), await download(url))));
}

const writeImageFile = (name, bytes) => writeFile(join(IMAGE_DIR, name), bytes);

await rm(IMAGE_DIR, { recursive: true, force: true });
await mkdir(join(IMAGE_DIR, 'legal'), { recursive: true });
const [kernel, busybox] = await Promise.all(ALPINE.packages.map(alpinePackage));
const v86Dir = dirname(createRequire(import.meta.url).resolve('v86/package.json'));
await Promise.all([
  writeImageFile('vmlinuz', requiredFile(kernel, (path) => path.startsWith('boot/vmlinuz'), 'kernel').bytes),
  initramfs(kernel, busybox).then((archive) => writeImageFile('initramfs.gz', gzipSync(archive, { level: 9 }))),
  copyFile(join(v86Dir, 'build/v86.wasm'), join(IMAGE_DIR, 'v86.wasm')),
  copyFile(join(v86Dir, 'LICENSE'), join(IMAGE_DIR, 'legal/v86-LICENSE')),
  writeImageFile('legal/packages.json', `${JSON.stringify(ALPINE, null, 2)}\n`),
  ...PINNED_DOWNLOADS.map(async ({ url, to, sha256: expected }) => writeImageFile(to, checked(url, await download(url), expected))),
]);
if (process.argv.includes('--sources')) await writeSources();
// The one file every package of this repository carries its third-party licence texts in.
const texts = await Promise.all(LEGAL_FILES.map(async (name) => `${name}\n\n${(await readFile(join(IMAGE_DIR, name), 'utf8')).trim()}\n`));
await writeFile(join(PACKAGE_DIR, 'THIRD_PARTY_NOTICES'), texts.join(`\n${'-'.repeat(78)}\n\n`));

const files = Object.fromEntries(
  await Promise.all(
    BOOT_FILES.map(async (name) => {
      const bytes = await readFile(join(IMAGE_DIR, name));
      return [name, { bytes: bytes.length, sha256: sha256(bytes) }];
    }),
  ),
);
const versions = Object.fromEntries(ALPINE.packages.map(({ name, version }) => [name, version]));
await writeImageFile('manifest.json', `${JSON.stringify({ versions, files }, null, 2)}\n`);
console.log(files);
