/** What a published tarball has to carry (check-packed-licenses.mjs), and that the release checks it first. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { packedProblems } from "./check-packed-licenses.mjs";

const root = mkdtempSync(join(tmpdir(), "packed-licenses-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** A folder whose own files are `built` and whose tarball holds `packed`. */
function pack(name, packed, built = { LICENSE: "MIT\n", THIRD_PARTY_NOTICES: "Node.js\n" }) {
  const dir = join(root, name);
  mkdirSync(join(dir, "package"), { recursive: true });
  for (const [file, text] of Object.entries(built)) writeFileSync(join(dir, file), text);
  for (const [file, text] of Object.entries({ "package.json": "{}", ...packed })) writeFileSync(join(dir, "package", file), text);
  execFileSync("tar", ["-czf", "x.tgz", "package"], { cwd: dir });
  return packedProblems(dir, dir);
}

test("regression: a tarball without a licence file, with an empty one or with another text is refused", () => {
  // regression: the publish step packed whatever `files` named, so a missing THIRD_PARTY_NOTICES went out unseen.
  assert.deepEqual(pack("whole", { LICENSE: "MIT\n", THIRD_PARTY_NOTICES: "Node.js\n" }), []);
  assert.match(pack("lacking", { LICENSE: "MIT\n" }).join(), /has no THIRD_PARTY_NOTICES/);
  assert.match(pack("empty", { LICENSE: " \n", THIRD_PARTY_NOTICES: "Node.js\n" }).join(), /LICENSE is empty/);
  assert.match(pack("stale", { LICENSE: "MIT\n", THIRD_PARTY_NOTICES: "old\n" }).join(), /THIRD_PARTY_NOTICES is not the one in/);
});

test("regression: the release checks both tarballs before it publishes", () => {
  const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
  const job = workflow.slice(workflow.indexOf("\n  publish:"));
  const at = [job.indexOf("run: pnpm build"), job.indexOf("node scripts/check-packed-licenses.mjs packages/core packages/browser"), job.indexOf("pnpm publish --access public")];
  assert.ok(at.every((index) => index > 0), at.join());
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
});
