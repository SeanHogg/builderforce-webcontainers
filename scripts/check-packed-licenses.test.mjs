/** What a published tarball has to carry (check-packed-licenses.mjs), and that the release checks it first. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { packedProblems, packInto } from "./check-packed-licenses.mjs";

const root = mkdtempSync(join(tmpdir(), "packed-licenses-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** A folder whose own files are `built` and whose tarball holds `packed`. */
function pack(name, packed, built = { LICENSE: "MIT\n", "NOTICE.md": "Keep it\n", THIRD_PARTY_NOTICES: "Node.js\n" }) {
  const dir = join(root, name);
  mkdirSync(join(dir, "package"), { recursive: true });
  for (const [file, text] of Object.entries(built)) writeFileSync(join(dir, file), text);
  for (const [file, text] of Object.entries({ "package.json": "{}", ...packed })) writeFileSync(join(dir, "package", file), text);
  execFileSync("tar", ["-czf", "x.tgz", "package"], { cwd: dir });
  return packedProblems(dir, dir);
}

test("regression: a tarball without a licence file, with an empty one or with another text is refused", () => {
  // regression: the publish step packed whatever `files` named, so a missing THIRD_PARTY_NOTICES went out unseen.
  assert.deepEqual(pack("whole", { LICENSE: "MIT\n", "NOTICE.md": "Keep it\n", THIRD_PARTY_NOTICES: "Node.js\n" }), []);
  assert.match(pack("unattributed", { LICENSE: "MIT\n", THIRD_PARTY_NOTICES: "Node.js\n" }).join(), /has no NOTICE\.md/);
  assert.match(pack("lacking", { LICENSE: "MIT\n" }).join(), /has no THIRD_PARTY_NOTICES/);
  assert.match(pack("empty", { LICENSE: " \n", THIRD_PARTY_NOTICES: "Node.js\n" }).join(), /LICENSE is empty/);
  assert.match(pack("stale", { LICENSE: "MIT\n", THIRD_PARTY_NOTICES: "old\n" }).join(), /THIRD_PARTY_NOTICES is not the one in/);
});

test("regression: the release checks both tarballs before it publishes", () => {
  const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const job = workflow.slice(workflow.indexOf("\n  publish:"));
  const at = [job.indexOf("run: pnpm build"), job.indexOf('node scripts/check-packed-licenses.mjs --keep "$RUNNER_TEMP/packed" packages/core packages/linux-image packages/browser'), job.indexOf('npm publish "${tgz[0]}" --access public --ignore-scripts')];
  assert.ok(at.every((index) => index > 0), at.join());
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  // regression: the publish packed the folder again, so the checked tarball was not the published one.
  assert.match(job, /tgz=\("\$RUNNER_TEMP\/packed\/\$\(basename "\$dir"\)"\/\*\.tgz\)/);
  assert.doesNotMatch(job, /^(?!\s*#).*pnpm publish/m);
  assert.match(job, /for dir in packages\/core packages\/linux-image packages\/browser; do/);
  // npm takes a version once: a re-run has to skip the package that already went out, so the publish stands in the `else`.
  const publish = /\n {6}- name: Publish\n[^]*?(?=\n\n|\n {6}- )/.exec(job)[0];
  assert.match(publish, /if \[ "\$\(npm view "\$name@\$version" version 2>\/dev\/null\)" = "\$version" \]; then\n +echo [^\n]*\n +else\n(?:(?! +fi\n)[^\n]*\n)* +npm publish [^\n]*\n +fi\n/);
});

test("regression: each package's tarball is kept in its own directory, and a workspace range is refused", () => {
  // regression: the tarballs were thrown away, and the core one's name also matches the browser package's pattern.
  const names = { core: "@s/web-core", browser: "@s/web" };
  for (const [folder, name] of Object.entries(names)) {
    const dir = join(root, "packages", folder);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
    packInto(dir, join(root, "kept", folder), (cwd) => writeFileSync(join(cwd, `${name.slice(1).replace("/", "-")}-1.0.0.tgz`), folder));
    assert.deepEqual(readdirSync(join(root, "kept", folder)), [`${name.slice(1).replace("/", "-")}-1.0.0.tgz`]);
    assert.deepEqual(readdirSync(dir), ["package.json"]);
  }
  const files = { LICENSE: "MIT\n", "NOTICE.md": "Keep it\n", THIRD_PARTY_NOTICES: "Node.js\n" };
  assert.match(pack("ranged", { ...files, "package.json": JSON.stringify({ dependencies: { a: "workspace:^" } }) }).join(), /still has a workspace: range/);
});

test("regression: a real pnpm packs, also on Windows and in a folder whose path has a space", () => {
  // regression: pnpm was started without a shell, and Windows cannot start its script that way.
  const dir = join(root, "with space & more");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@s/real", version: "1.0.0" }));
  for (const file of ["LICENSE", "NOTICE.md", "THIRD_PARTY_NOTICES"]) writeFileSync(join(dir, file), "text\n");
  packInto(dir, join(root, "out of it"));
  assert.deepEqual(packedProblems(join(root, "out of it"), dir), []);
});
