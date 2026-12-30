import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { ALPINE, sha256 } from './imagePins.mjs';
import { writeSources } from './releaseSources.mjs';

test('regression: every Alpine source has an archive digest and a full recipe commit', () => {
  for (const pkg of ALPINE.packages) {
    assert.match(pkg.buildFilesCommit, /^[0-9a-f]{40}$/);
    assert.ok(pkg.sources.length);
    for (const source of pkg.sources) {
      assert.match(source.url, /^https:\/\//);
      assert.match(source.sha256, /^[a-f0-9]{64}$/);
    }
  }
});

test('regression: archive only the matching recipe at its pinned commit and reject corrupt sources', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'image-recipe-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  const commit = () => git('-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
  const recipe = join(repo, 'main', 'busybox', 'APKBUILD');
  await mkdir(join(repo, 'main', 'busybox'), { recursive: true });
  await writeFile(recipe, 'pinned recipe');
  await writeFile(join(repo, 'unrelated'), 'other package');
  git('init', '--quiet', '--template=');
  git('add', 'main', 'unrelated');
  commit();
  const buildFilesCommit = git('rev-parse', 'HEAD').trim();
  await writeFile(recipe, 'new recipe');
  git('add', 'main');
  commit();
  const bytes = Buffer.from('source');
  const pkg = { buildFilesCommit, origin: 'busybox', version: '1', sources: [{ url: 'https://example.invalid/file', sha256: sha256(bytes) }] };
  const out = join(repo, 'out');
  await writeSources(out, [pkg], async () => bytes, repo);
  const tar = gunzipSync(await readFile(join(out, 'alpine-busybox-1-build-files.tar.gz'))).toString('utf8');
  assert.match(tar, /main\/busybox\/APKBUILD/);
  assert.match(tar, /pinned recipe/);
  assert.doesNotMatch(tar, /new recipe|other package/);
  await assert.rejects(writeSources(out, [pkg], async () => Buffer.from('bad'), repo), /SHA-256 mismatch/);
  assert.deepEqual(await readFile(join(out, 'file')), bytes);
  await assert.rejects(writeSources(out, [{ ...pkg, buildFilesCommit: 'HEAD' }], async () => bytes, repo), /pinned Alpine commit/);
});
