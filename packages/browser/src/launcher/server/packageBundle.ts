/** Finding an optional npm package that carries files the launcher serves, and reading one of its files safely. */
import { access, readFile, realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isInside } from '../../shared/containedFile.js';

export const holdsFile = (dir: string, file: string) => access(join(dir, file)).then(() => true, () => false);

function packageDir(packageName: string, from: string): string | undefined {
  try {
    return dirname(createRequire(join(from, 'noop.js')).resolve(`${packageName}/package.json`));
  } catch {
    return undefined;
  }
}

/** The package's directory, when it holds `requiredFile`: the one beside the project, else the one beside this package. */
export async function findPackageDir(packageName: string, projectDir: string, requiredFile: string): Promise<string | undefined> {
  const project = packageDir(packageName, projectDir);
  if (project && await holdsFile(project, requiredFile)) return project;
  const bundled = packageDir(packageName, fileURLToPath(new URL('.', import.meta.url)));
  return bundled && bundled !== project && await holdsFile(bundled, requiredFile) ? bundled : undefined;
}

/** A file of the bundle at `relativePath`; null when it is missing or resolves outside `dir`. */
export async function readBundleFile(dir: string, relativePath: string): Promise<{ body: Buffer; path: string } | null> {
  if (!relativePath || relativePath.split('/').some((segment) => segment === '..' || segment === '' || segment.includes('\\'))) return null;
  let root: string;
  let real: string;
  try {
    root = await realpath(dir);
    real = await realpath(join(root, ...relativePath.split('/')));
  } catch {
    return null;
  }
  if (!isInside(root, real) || !(await stat(real)).isFile()) return null;
  return { body: await readFile(real), path: real };
}
