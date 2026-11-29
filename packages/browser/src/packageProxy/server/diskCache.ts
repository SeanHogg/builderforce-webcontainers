import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { PackageCache } from '@seanhogg/builderforce-webcontainers-core';

/**
 * The installer's `PackageCache` port on disk, so a proxy restart keeps its
 * tarballs, packuments and transformed modules. A key is hashed into a file name
 * (`ab/cdef…`), so no key can name a path outside `dir`. A write goes to a
 * temporary file first, so a reader never sees half of one.
 */
export function createDiskPackageCache(dir: string): PackageCache {
  const fileOf = (key: string) => {
    const hash = createHash('sha256').update(key).digest('hex');
    return join(dir, hash.slice(0, 2), hash.slice(2));
  };
  return {
    async get(key) {
      try {
        return new Uint8Array(await readFile(fileOf(key)));
      } catch {
        return undefined; // absent (or unreadable) is a miss
      }
    },
    async put(key, data) {
      const file = fileOf(key);
      const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
      await mkdir(dirname(file), { recursive: true });
      await writeFile(temporary, data);
      await rename(temporary, file);
    },
  };
}
