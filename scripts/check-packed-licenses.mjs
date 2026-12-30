#!/usr/bin/env node
/**
 * Packs the package folders it is given and fails when a tarball lacks LICENSE, NOTICE.md or THIRD_PARTY_NOTICES, has
 * another text than the built folder, or still names a workspace dependency. Run after the build.
 *
 *   node scripts/check-packed-licenses.mjs [--keep <dir>] <package folder>...
 *
 * `--keep` leaves each tarball in `<dir>/<folder name>/`, so the release publishes the very files that were checked. One
 * directory each, because the core tarball's name also matches the browser package's pattern.
 */
import { execFileSync, execSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PACKED_FILES = ["LICENSE", "NOTICE.md", "THIRD_PARTY_NOTICES"];

/** What is wrong with the one tarball in `packed`, made from the package folder `dir`. */
export function packedProblems(packed, dir) {
  const tarballs = readdirSync(packed).filter((file) => file.endsWith(".tgz"));
  if (tarballs.length !== 1) return [`${dir}: ${tarballs.length} tarballs packed, not 1`];
  // Paths relative to `packed`: tar reads `C:` in an absolute one as a host name.
  const tar = (...args) => execFileSync("tar", args, { cwd: packed, encoding: "utf8", maxBuffer: 1 << 28 });
  const names = new Set(tar("-tzf", tarballs[0]).split(/\r?\n/));
  const problems = PACKED_FILES.flatMap((file) => {
    if (!names.has(`package/${file}`)) return [`${tarballs[0]} has no ${file}`];
    const text = tar("-xOzf", tarballs[0], `package/${file}`);
    if (!text.trim()) return [`${tarballs[0]}: ${file} is empty`];
    return text === readFileSync(join(dir, file), "utf8") ? [] : [`${tarballs[0]}: ${file} is not the one in ${dir}`];
  });
  if (tar("-xOzf", tarballs[0], "package/package.json").includes('"workspace:')) problems.push(`${tarballs[0]}: package.json still has a workspace: range`);
  return problems;
}

/** The one command a shell gets: pnpm is a script on Windows, which needs a shell, so no path or name goes in here. */
const packHere = (cwd) => execSync("pnpm pack", { cwd, stdio: ["ignore", "ignore", "inherit"] });

/** Packs the package folder `dir` into the directory `into`. */
export function packInto(dir, into, pack = packHere) {
  const { name, version } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  // What npm and pnpm call the tarball, which they leave in the package folder.
  const made = join(dir, `${name.replace("@", "").replace("/", "-")}-${version}.tgz`);
  rmSync(made, { force: true });
  pack(dir);
  mkdirSync(into, { recursive: true });
  copyFileSync(made, join(into, basename(made)));
  rmSync(made);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--keep");
  const kept = at < 0 ? null : resolve(args.splice(at, 2)[1]);
  const root = kept ?? mkdtempSync(join(tmpdir(), "packed-licenses-"));
  const problems = args.length === 0 ? ["name the package folders to check"] : [];
  try {
    for (const dir of args) {
      const into = join(root, basename(resolve(dir)));
      packInto(dir, into);
      problems.push(...packedProblems(into, dir));
    }
  } finally {
    if (!kept) rmSync(root, { recursive: true, force: true });
  }
  if (problems.length > 0) {
    console.error(`Packed licences: ${problems.length} problem(s).\n  - ${problems.join("\n  - ")}`);
    process.exit(1);
  }
  console.log(`Packed licences: ok (${args.join(", ")}).`);
}
