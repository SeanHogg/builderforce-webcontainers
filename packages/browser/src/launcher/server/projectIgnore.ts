/**
 * The project's `.gitignore` rules, with git's semantics: the root `.gitignore` plus every nested
 * one (patterns relative to its own directory; a deeper rule overrides a shallower one), the
 * root's `.git/info/exclude` (lowest precedence), and `!` negation. A directory that is ignored
 * hides everything under it (a file cannot be re-included beneath an ignored directory).
 *
 * The ONE ignore predicate of the launcher: the tree walk (`projectFiles.ts`), the change reader
 * and the watcher all ask it. A project with no `.gitignore` and no `.git/info/exclude` ignores
 * nothing. Matchers are cached per directory; the walk refreshes each directory's matcher from the
 * listing it already read (no extra traversal), and the watcher refreshes one when its `.gitignore`
 * changes.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import ignore, { type Ignore } from 'ignore';
import { mapLimit } from '../../shared/mapLimit.js';
import { READ_CONCURRENCY } from './projectPaths.js';
import { isEnvFile } from '../../shared/secretFiles.js';

export interface ProjectIgnore {
  /**
   * Re-read the rules of one directory (`dir` is project-relative, `''` is the project root).
   * `present: false` says the directory has no `.gitignore`, so the file is not read (the root still
   * reads `.git/info/exclude`).
   */
  refresh(dir: string, present?: boolean): Promise<void>;
  /**
   * Load the rules of every not-yet-known directory above `path` (project root first), so a path
   * seen alone (a change event under a directory no walk has listed) is judged by the rules that
   * govern it. A directory whose rules are already known (loaded, or known to have none) is not re-read.
   */
  ensureLoaded(path: string): Promise<void>;
  /** Whether the entry `path` is ignored by its own directory chain's rules (its parent directories are known not to be ignored: the walk never enters one). */
  ignores(path: string, isDirectory: boolean): boolean;
  /** Whether `path` is ignored, or lies under an ignored directory (for a path seen alone: a change event, a first root). */
  ignoresWithin(path: string, isDirectory?: boolean): boolean;
}

/** The text of a file, or null when it is not there (or is a directory). Any other failure is thrown, not hidden. */
async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return null;
    throw error;
  }
}

export interface ProjectIgnoreOptions {
  /**
   * Match names without regard to case. Git's default follows the filesystem: case-insensitive on
   * Windows and macOS, case-sensitive on Linux. Injectable so tests do not depend on the platform.
   */
  ignoreCase?: boolean;
}

/** The ignore rules of the project at `root` (its real path). */
export function createProjectIgnore(root: string, options: ProjectIgnoreOptions = {}): ProjectIgnore {
  const ignoreCase = options.ignoreCase ?? process.platform !== 'linux';
  /** The rules of each directory that has any. */
  const matchers = new Map<string, Ignore>();
  /** The directories whose rules have been loaded (with or without a result): distinct from having a matcher. */
  const known = new Set<string>();

  /** The verdict of the rules on `path` alone: deeper directories' rules override shallower ones. */
  function decide(path: string, isDirectory: boolean): boolean {
    if (matchers.size === 0) return false;
    const segments = path.split('/');
    let verdict = false;
    let dir = '';
    for (let i = 0; i < segments.length; i++) {
      const matcher = matchers.get(dir);
      if (matcher) {
        const relative = segments.slice(i).join('/');
        const result = matcher.test(isDirectory ? `${relative}/` : relative);
        if (result.ignored) verdict = true;
        else if (result.unignored) verdict = false;
      }
      dir = dir ? `${dir}/${segments[i]}` : (segments[i] as string);
    }
    return verdict;
  }

  /** Env files (`shared/secretFiles.ts`) are kept even when git ignores them: services read them, and a git clone would not have them, so the launcher carries them. */
  const kept = (path: string, isDirectory: boolean) => !isDirectory && isEnvFile(path.slice(path.lastIndexOf('/') + 1));

  const self: ProjectIgnore = {
    async refresh(dir, present = true) {
      const base = dir === '' ? root : join(root, ...dir.split('/'));
      const [exclude, rules] = await Promise.all([
        dir === '' ? readOptional(join(root, '.git', 'info', 'exclude')) : null,
        present ? readOptional(join(base, '.gitignore')) : null,
      ]);
      known.add(dir);
      if (exclude === null && rules === null) {
        matchers.delete(dir); // a deleted .gitignore drops its rules
        return;
      }
      const matcher = ignore({ ignorecase: ignoreCase });
      if (exclude !== null) matcher.add(exclude);
      if (rules !== null) matcher.add(rules);
      matchers.set(dir, matcher);
    },
    async ensureLoaded(path) {
      const segments = path.split('/');
      const missing = segments.map((_, i) => segments.slice(0, i).join('/')).filter((dir) => !known.has(dir));
      if (missing.length) await mapLimit(missing, READ_CONCURRENCY, (dir) => self.refresh(dir));
    },
    ignores(path, isDirectory) {
      return decide(path, isDirectory) && !kept(path, isDirectory);
    },
    ignoresWithin(path, isDirectory = false) {
      if (matchers.size === 0) return false;
      const segments = path.split('/');
      for (let i = 1; i < segments.length; i++) {
        if (decide(segments.slice(0, i).join('/'), true)) return true;
      }
      return self.ignores(path, isDirectory);
    },
  };
  return self;
}
