/** The unified-diff parser and applier behind `patchedDependencies`: modify, add, delete, rename, several hunks, and a context mismatch that fails loudly. */
import { describe, expect, it } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { applyFilePatch, applyPatch, parsePatch, PatchError } from '../../src/installer/applyPatch.js';

const numbered = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => `line ${from + k}`);
const text = (lines: string[]) => lines.join('\n') + '\n';

/** Two hunks on dist/a.js (one changes line 3, one adds after line 18), as `pnpm patch-commit` writes them. */
const TWO_HUNKS = `diff --git a/dist/a.js b/dist/a.js
index 67b16cbc4944bd773d2f0b1c9787f258208fc918..47452a0adb5b98248feef2cb9ec1f61723726d67 100644
--- a/dist/a.js
+++ b/dist/a.js
@@ -1,5 +1,5 @@ export function first() {
 line 1
 line 2
-line 3
+line three
 line 4
 line 5
@@ -16,4 +16,6 @@
 line 16
 line 17
 line 18
+added a
+added b
 line 19
`;

describe('parsePatch', () => {
  it('reads files, kinds, paths without a/ b/, and hunks with their counts', () => {
    const [file] = parsePatch(TWO_HUNKS);
    expect(file).toMatchObject({ kind: 'modify', oldPath: 'dist/a.js', newPath: 'dist/a.js' });
    expect(file!.hunks.map((h) => [h.oldStart, h.oldLines, h.newStart, h.newLines])).toEqual([[1, 5, 1, 5], [16, 4, 16, 6]]);
    expect(file!.hunks[0]!.lines.filter((l) => l.op !== ' ')).toEqual([{ op: '-', text: 'line 3' }, { op: '+', text: 'line three' }]);
  });

  it('reads added, deleted and renamed files, and CRLF patch files', () => {
    const patch = [
      'diff --git a/new.js b/new.js',
      'new file mode 100644',
      'index 0000000..1111111',
      '--- /dev/null',
      '+++ b/new.js',
      '@@ -0,0 +1,2 @@',
      '+one',
      '+two',
      'diff --git a/old.js b/old.js',
      'deleted file mode 100644',
      '--- a/old.js',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-gone',
      'diff --git a/from.js b/to.js',
      'similarity index 100%',
      'rename from from.js',
      'rename to to.js',
      '',
    ].join('\r\n');
    expect(parsePatch(patch).map(({ kind, oldPath, newPath }) => ({ kind, oldPath, newPath }))).toEqual([
      { kind: 'add', oldPath: undefined, newPath: 'new.js' },
      { kind: 'delete', oldPath: 'old.js', newPath: undefined },
      { kind: 'rename', oldPath: 'from.js', newPath: 'to.js' },
    ]);
  });

  it('a removed line that starts with "--" stays in its hunk', () => {
    const [file] = parsePatch('--- a/x.sql\n+++ b/x.sql\n@@ -1,2 +1,1 @@\n--- a comment\n keep\n');
    expect(file!.hunks[0]!.lines).toEqual([{ op: '-', text: '-- a comment' }, { op: ' ', text: 'keep' }]);
  });

  it('a truncated hunk and a binary diff are errors naming the patch', () => {
    expect(() => parsePatch('--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n a\n', 'p/x.patch')).toThrow(/patch p\/x\.patch, x: hunk @@ -1,3 \+1,3 @@ is truncated/);
    expect(() => parsePatch('diff --git a/i.png b/i.png\nBinary files a/i.png and b/i.png differ\n', 'p/x.patch')).toThrow(PatchError);
  });
});

describe('applyFilePatch', () => {
  it('modifies a file with several hunks', () => {
    const [file] = parsePatch(TWO_HUNKS);
    const out = applyFilePatch(text(numbered(1, 20)), file!)!;
    expect(out.split('\n').slice(0, 4)).toEqual(['line 1', 'line 2', 'line three', 'line 4']);
    expect(out).toContain('line 18\nadded a\nadded b\nline 19\nline 20\n');
  });

  it('finds a hunk whose lines moved (the file has extra lines above it), as patch does', () => {
    const [file] = parsePatch(TWO_HUNKS);
    const out = applyFilePatch(text(['header', 'header 2', ...numbered(1, 20)]), file!)!;
    expect(out).toContain('line 2\nline three\nline 4');
    expect(out).toContain('line 18\nadded a\nadded b\nline 19');
  });

  it('adds a file, and deletes one', () => {
    const [added, deleted] = parsePatch('--- /dev/null\n+++ b/n.js\n@@ -0,0 +1,2 @@\n+one\n+two\n--- a/o.js\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b\n');
    expect(applyFilePatch(undefined, added!)).toBe('one\ntwo\n');
    expect(applyFilePatch('a\nb\n', deleted!)).toBeUndefined();
  });

  it('keeps a missing final newline, and a CRLF file stays CRLF', () => {
    const [file] = parsePatch('--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n\\ No newline at end of file\n');
    expect(applyFilePatch('a\nb', file!)).toBe('a\nc');
    const [crlf] = parsePatch('--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n');
    expect(applyFilePatch('a\r\nb\r\n', crlf!)).toBe('a\r\nc\r\n');
  });

  it('regression: a file that mixes LF and CRLF matches line by line, and every untouched line keeps its own ending', () => {
    const [file] = parsePatch('--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n');
    // `a` ends CRLF (the file's ending, which the added line takes), `b` and `c` end LF.
    expect(applyFilePatch('a\r\nb\nc\n', file!)).toBe('a\r\nB\r\nc\n');
  });

  it('regression: an old-side "No newline at end of file" applies to a source that has no final newline', () => {
    const [file] = parsePatch('--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n');
    expect(applyFilePatch('a\nb', file!)).toBe('a\nc\n'); // the new side has a newline: one is added
  });

  it('regression: an old-side "No newline at end of file" is an error when the source ends with a newline', () => {
    const [file] = parsePatch('--- a/x\n+++ b/x\n@@ -1,2 +1,2 @@\n a\n-b\n\\ No newline at end of file\n+c\n');
    expect(() => applyFilePatch('a\nb\n', file!, 'p.patch')).toThrow('patch p.patch, x: hunk 1 (@@ -1,2 +1,2 @@) does not apply: the patch says the file has no newline at its end, but it has one');
    expect(() => applyFilePatch('a\nb\nmore\n', file!, 'p.patch')).toThrow(/the patch says its last line ends the file, but more lines follow it/);
  });

  it('regression: a context mismatch is an error naming the patch, the file and the hunk, never a skip', () => {
    const [file] = parsePatch(TWO_HUNKS);
    const changed = numbered(1, 20).map((line) => (line === 'line 17' ? 'line seventeen' : line));
    expect(() => applyFilePatch(text(changed), file!, 'frontend/patches/a.patch')).toThrow(
      'patch frontend/patches/a.patch, dist/a.js: hunk 2 (@@ -16,4 +16,6 @@) does not apply: line 17 is "line seventeen", the hunk expects "line 17"',
    );
  });

  it('an added file the package already has, or a modified file it lacks, is an error', () => {
    const [added] = parsePatch('--- /dev/null\n+++ b/n.js\n@@ -0,0 +1 @@\n+one\n');
    expect(() => applyFilePatch('exists\n', added!)).toThrow(/already has it/);
    const [file] = parsePatch(TWO_HUNKS);
    expect(() => applyFilePatch(undefined, file!)).toThrow(/the package has no such file/);
  });
});

describe('applyPatch on a package directory', () => {
  const PKG = '/node_modules/pkg';
  const seed = () => {
    const fs = new VirtualFileSystem();
    fs.writeFile(`${PKG}/dist/a.js`, text(numbered(1, 20)));
    fs.writeFile(`${PKG}/old.js`, 'gone\n');
    fs.writeFile(`${PKG}/from.js`, 'moved\n');
    return fs;
  };
  const MULTI = `${TWO_HUNKS}diff --git a/new.js b/new.js
new file mode 100644
--- /dev/null
+++ b/new.js
@@ -0,0 +1 @@
+fresh
diff --git a/old.js b/old.js
deleted file mode 100644
--- a/old.js
+++ /dev/null
@@ -1 +0,0 @@
-gone
diff --git a/from.js b/to.js
similarity index 100%
rename from from.js
rename to to.js
`;

  it('modifies, adds, deletes and renames files under the package root', () => {
    const fs = seed();
    applyPatch(fs, PKG, MULTI, 'p.patch');
    expect(fs.readText(`${PKG}/dist/a.js`)).toContain('line three');
    expect(fs.readText(`${PKG}/new.js`)).toBe('fresh\n');
    expect(fs.exists(`${PKG}/old.js`)).toBe(false);
    expect(fs.exists(`${PKG}/from.js`)).toBe(false);
    expect(fs.readText(`${PKG}/to.js`)).toBe('moved\n');
  });

  it('writes nothing when any hunk fails', () => {
    const fs = seed();
    fs.writeFile(`${PKG}/old.js`, 'not what the patch removes\n');
    expect(() => applyPatch(fs, PKG, MULTI, 'p.patch')).toThrow(/patch p\.patch, old\.js: hunk 1 \(@@ -1 \+0,0 @@\) does not apply/);
    expect(fs.readText(`${PKG}/dist/a.js`)).not.toContain('line three');
    expect(fs.exists(`${PKG}/new.js`)).toBe(false);
  });

  it('refuses a path that leaves the package', () => {
    expect(() => applyPatch(seed(), PKG, '--- /dev/null\n+++ b/../escape.js\n@@ -0,0 +1 @@\n+x\n', 'p.patch')).toThrow(/leaves the package/);
  });
});

it('prefers the later match on equal drift and handles very distant patch offsets', () => {
  const [tie] = parsePatch('--- a/x\n+++ b/x\n@@ -2 +2 @@\n-old\n+new\n');
  expect(applyFilePatch('old\nother\nold\n', tie!)).toBe('old\nother\nnew\n');
  const [far] = parsePatch('--- a/x\n+++ b/x\n@@ -1000000000,3 +1000000000,3 @@\n same\n same\n-old\n+new\n');
  expect(applyFilePatch('same\n'.repeat(5000) + 'old\n', far!)).toBe('same\n'.repeat(5000) + 'new\n');
});
