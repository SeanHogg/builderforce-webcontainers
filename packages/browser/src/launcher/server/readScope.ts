/**
 * What the launcher reads of a project whose processes are all scoped to their services: exactly what some process's
 * view (node/fsScope.ts) can open, and nothing else. A view sees its service's folder, the packages it links (the
 * page resolves them from the same manifests and tsconfig `paths` through shared/localLinks.ts, as `expandLinkedRoots`
 * does here), the folders it declares in `reads`, and the workspace root's shared entries (shared/sharedRoot.ts, the
 * list the views use). A file outside all of them could never be opened by a process: reading it would only cost the
 * read, the transfer and the page's memory.
 *
 * The page asks for this scope (`only`) when every service that runs processes has a folder of its own and the
 * manifest has no `setup` steps (those run unscoped, at the workspace root); otherwise the whole project is read.
 */
import { isSharedRootName } from '../../shared/sharedRoot.js';
import { normalizeRoot } from '../../shared/localLinks.js';

export interface ReadScope {
  /** The folders read (project-relative): the services', their linked packages', their declared reads. */
  readonly roots: readonly string[];
  /** Whether the project-relative `path` (a file or a folder) is inside the scope. */
  includes(path: string): boolean;
}

/** The scope over `roots` (as `expandLinkedRoots` returns them) plus the workspace root's shared entries. */
export function createReadScope(roots: readonly string[]): ReadScope {
  const folders = [...new Set(roots.map(normalizeRoot).filter(Boolean))];
  return {
    roots: folders,
    includes(path) {
      const rel = normalizeRoot(path);
      if (!rel) return false;
      const top = rel.split('/')[0]!;
      if (isSharedRootName(top)) return true;
      return folders.some((folder) => rel === folder || rel.startsWith(`${folder}/`));
    },
  };
}
