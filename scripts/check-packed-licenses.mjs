#!/usr/bin/env node
/**
 * Packs the package folders it is given, as `pnpm publish` does, and fails when a tarball lacks LICENSE or
 * THIRD_PARTY_NOTICES, or has another text than the built folder. Run after the build, before the publish.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PACKED_FILES = ["LICENSE", "THIRD_PARTY_NOTICES"];

/** What is wrong with the one tarball in `packed`, made from the package folder `dir`. */
export function packedProblems(packed, dir) {
  const tarballs = readdirSync(packed).filter((file) => file.endsWith(".tgz"));
  if (tarballs.length !== 1) return [`${dir}: ${tarballs.length} tarballs packed, not 1`];
  // Paths relative to `packed`: tar reads `C:` in an absolute one as a host name.
  const tar = (...args) => execFileSync("tar", args, { cwd: packed, encoding: "utf8", maxBuffer: 1 << 28 });
  const names = new Set(tar("-tzf", tarballs[0]).split(/\r?\n/));
  return PACKED_FILES.flatMap((file) => {
    if (!names.has(`package/${file}`)) return [`${tarballs[0]} has no ${file}`];
    const text = tar("-xOzf", tarballs[0], `package/${file}`);
    if (!text.trim()) return [`${tarballs[0]}: ${file} is empty`];
    return text === readFileSync(join(dir, file), "utf8") ? [] : [`${tarballs[0]}: ${file} is not the one in ${dir}`];
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dirs = process.argv.slice(2);
  const problems = dirs.flatMap((dir) => {
    const packed = mkdtempSync(join(tmpdir(), "packed-licenses-"));
    try {
      execFileSync("pnpm", ["pack", "--pack-destination", packed], { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
      return packedProblems(packed, dir);
    } finally {
      rmSync(packed, { recursive: true, force: true });
    }
  });
  if (dirs.length === 0) problems.push("name the package folders to check");
  if (problems.length > 0) {
    console.error(`Packed licences: ${problems.length} problem(s).\n  - ${problems.join("\n  - ")}`);
    process.exit(1);
  }
  console.log(`Packed licences: ok (${dirs.join(", ")}).`);
}
