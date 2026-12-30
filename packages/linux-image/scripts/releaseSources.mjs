/** Match the Alpine binaries with their original sources and the build recipes at their exact commits. */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { sha256 } from './imagePins.mjs';

const exec = promisify(execFile);
const APORTS = 'https://github.com/alpinelinux/aports.git';

/** Archive only the requested package tree. An unavailable commit must never fall back to a branch tip. */
async function writeBuildFiles(dir, { origin, version, buildFilesCommit }, remote = APORTS) {
  if (!/^[0-9a-f]{40}$/.test(buildFilesCommit)) throw new Error('Expected a pinned Alpine commit.');
  const repo = await mkdtemp(join(tmpdir(), 'aports-'));
  const git = (...args) => exec('git', args, { cwd: repo, timeout: 180_000, windowsHide: true });
  try {
    await git('init', '--bare', '--quiet');
    await git('fetch', '--quiet', '--no-tags', '--depth=1', remote, buildFilesCommit);
    const output = join(dir, `alpine-${origin}-${version}-build-files.tar.gz`);
    await git('archive', '--format=tar.gz', '--output', output, buildFilesCommit, '--', `main/${origin}`);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

export async function writeSources(dir, packages, download, remote) {
  await mkdir(dir, { recursive: true });
  for (const pkg of packages) {
    await writeBuildFiles(dir, pkg, remote);
    for (const { url, sha256: expected } of pkg.sources) {
      const bytes = await download(url);
      if (sha256(bytes) !== expected) throw new Error(`${url}: source SHA-256 mismatch.`);
      await writeFile(join(dir, basename(url)), bytes);
    }
  }
}
