/**
 * Package specifiers as `npm install` and package.json write them:
 * `react`, `react@^18`, `@scope/pkg@latest`, and aliases (`foo@npm:bar@^1`).
 * A pnpm workspace's `workspace:` protocol (`workspace:*`, `workspace:^1.2.0`, `workspace:other@*`,
 * `workspace:../path`) names a project of the same workspace: the installer links it, never the registry.
 * Git, file and URL specs are recognised so they can be declined with a reason.
 */

export interface ParsedSpec {
  /** The name it is installed under (the alias, for `npm:` specs). */
  name: string;
  /** The registry package actually fetched (for a `workspace:` spec: the workspace project's package name). */
  registryName: string;
  /** A semver range or a dist-tag. `''` when none was given. */
  range: string;
  /** A local directory dependency (`link:` or `file:`): the path as written, relative to the declaring package. */
  local?: string;
  /** A `workspace:` dependency: what followed `workspace:` (`*`, `^`, `~` or a semver range) for the project named `registryName`. */
  workspace?: string;
}

const UNSUPPORTED = /^(?:git\+|git:|github:|gitlab:|bitbucket:|file:|link:|https?:)/;
/** `link:../lib` and `file:../lib`; a `file:` tarball (`.tgz`) is not a directory. */
const LOCAL_DIRECTORY = /^(?:link|file):(?!.*\.(?:tgz|tar\.gz)$)(.+)$/;
const WORKSPACE = /^workspace:(.*)$/;
/** `workspace:other@^1` / `workspace:@scope/other`: another project's name, with an optional range. */
const WORKSPACE_ALIAS = /^((?:@[^/@\s]+\/)?[A-Za-z][^@\s]*)(?:@(.*))?$/;

/** What follows `workspace:`: a relative path, another project's name (an alias), or a range for the project of the same name. */
function workspaceSpec(name: string, rest: string): ParsedSpec {
  if (rest.startsWith('.') || rest.startsWith('/')) return { name, registryName: name, range: '', local: rest };
  const alias = rest === 'x' || rest === 'X' ? null : WORKSPACE_ALIAS.exec(rest);
  if (alias) return { name, registryName: alias[1]!, range: '', workspace: alias[2]?.trim() || '*' };
  return { name, registryName: name, range: '', workspace: rest || '*' };
}

/**
 * Split `name@range` at the `@` after the name (a scope's leading `@` is part of the name): `x` → `{ name: 'x',
 * range: '' }`, `@s/x@>=1 <2` → `{ name: '@s/x', range: '>=1 <2' }`. The one splitter for CLI specs, override
 * selectors and `patchedDependencies` keys.
 */
export function splitNameRange(spec: string): { name: string; range: string } {
  const at = spec.indexOf('@', spec.startsWith('@') ? 1 : 0);
  return at < 0 ? { name: spec, range: '' } : { name: spec.slice(0, at), range: spec.slice(at + 1) };
}

/** Split `name@range` (the CLI form). */
export function parseInstallSpec(spec: string): ParsedSpec {
  const { name, range } = splitNameRange(spec);
  return parseDependency(name, range);
}

/** A package.json `dependencies` entry: `"foo": "npm:bar@^1"` or `"foo": "^1"`. */
export function parseDependency(name: string, range: string): ParsedSpec {
  if (!name || /\s/.test(name)) throw new Error(`Invalid package name "${name}".`);
  if (range.startsWith('npm:')) {
    const inner = parseInstallSpec(range.slice(4));
    return { name, registryName: inner.registryName, range: inner.range };
  }
  const local = LOCAL_DIRECTORY.exec(range.trim());
  if (local) return { name, registryName: name, range: '', local: local[1]!.trim() };
  const workspace = WORKSPACE.exec(range.trim());
  if (workspace) return workspaceSpec(name, workspace[1]!.trim());
  if (UNSUPPORTED.test(range) || /^[^@/\s]+\/[^@/\s]+(#.*)?$/.test(range)) {
    throw new Error(`"${name}@${range}": only registry packages are supported (not git, tarball or URL dependencies).`);
  }
  return { name, registryName: name, range: range.trim() };
}

export interface PackageJson {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  bin?: string | Record<string, string>;
  [key: string]: unknown;
}

export function sortObject(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
