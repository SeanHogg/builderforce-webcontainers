/**
 * `pnpm install --frozen-lockfile`'s check: a project's package.json must declare exactly the dependencies its
 * `importers.<path>` block was locked for, each with the same specifier, field by field. As pnpm's
 * `satisfiesPackageManifest`:
 *
 * - A direct dependency the lock's `overrides` rewrite is locked with the override's spec (`"x": "^1"` under
 *   `x: workspace:*` is locked as `workspace:*`), so either spec is accepted for it.
 * - With `autoInstallPeers` (the lock's `settings.autoInstallPeers`, true by default as in pnpm), the project's own
 *   `peerDependencies` that no dependency field declares are locked as `dependencies`, so they count as such.
 */
import { IMPORTER_FIELDS, type PnpmImporter } from './pnpmLock.js';
import { splitNameRange, type PackageJson } from './spec.js';

/** pnpm's parent delimiter in an override selector: a `>` not preceded by a space, `|` or `@` (those are ranges). */
const PARENT_DELIMITER = /[^ |@]>/;

/**
 * An override selector's package name: `x`, `x@<2`, `@s/x@>=1 <2`, `vite@>=8 <8.3.3` → the name; `a>b` and
 * `a@1>b@2` (scoped to a parent) → `b`.
 */
export function overriddenName(selector: string): string {
  const cut = selector.search(PARENT_DELIMITER);
  const child = cut < 0 ? selector : selector.slice(cut + 2);
  return splitNameRange(child).name;
}

/** The specs the lock may record for a direct dependency `name` declared as `declared`. */
function acceptedSpecs(name: string, declared: string, overrides: Readonly<Record<string, string>>): Set<string> {
  const accepted = new Set([declared]);
  for (const [selector, spec] of Object.entries(overrides)) if (overriddenName(selector) === name) accepted.add(spec);
  return accepted;
}

/** The dependency fields pnpm compares: with `autoInstallPeers`, undeclared peers join `dependencies`. */
function comparedFields(pkg: PackageJson, autoInstallPeers: boolean): PackageJson {
  if (!autoInstallPeers || !pkg.peerDependencies) return pkg;
  const declared = new Set(IMPORTER_FIELDS.flatMap((field) => Object.keys(pkg[field] ?? {})));
  const peers = Object.fromEntries(Object.entries(pkg.peerDependencies).filter(([name]) => !declared.has(name)));
  return { ...pkg, dependencies: { ...peers, ...pkg.dependencies } };
}

/**
 * Every way `pkg` (the project `importer`) and its lock block disagree, as sentences naming the dependency; empty when
 * they agree. A project with no block at all is one disagreement.
 */
export function importerDrift(
  importer: string,
  manifest: PackageJson,
  block: PnpmImporter | undefined,
  overrides: Readonly<Record<string, string>> = {},
  autoInstallPeers = true,
): string[] {
  const pkg = comparedFields(manifest, autoInstallPeers);
  const declaredAny = IMPORTER_FIELDS.some((field) => Object.keys(pkg[field] ?? {}).length > 0);
  if (!block) return declaredAny ? [`${importer}: the project is not in pnpm-lock.yaml`] : [];
  const drift: string[] = [];
  for (const field of IMPORTER_FIELDS) {
    const declared = pkg[field] ?? {};
    const locked = block.specifiers[field];
    for (const [name, spec] of Object.entries(declared)) {
      const at = locked[name];
      if (at === undefined) drift.push(`${importer}: ${field}.${name} ("${spec}") is not in pnpm-lock.yaml`);
      else if (!acceptedSpecs(name, spec, overrides).has(at)) drift.push(`${importer}: ${field}.${name} is "${spec}" in package.json but "${at}" in pnpm-lock.yaml`);
    }
    for (const name of Object.keys(locked)) if (!Object.hasOwn(declared, name)) drift.push(`${importer}: ${field}.${name} is in pnpm-lock.yaml but not in package.json`);
  }
  return drift;
}
