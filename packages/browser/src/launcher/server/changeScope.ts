/**
 * Which changed paths `/__bf/changes` sends: those the last `only` files request read the scope of, and ALWAYS the
 * manifest file (and the folder holding it, so a deleted `.builderforce` reaches the page): the page's plugins follow
 * manifest edits (`page/manifestWatch.ts`), and a scoped read does not list the manifest.
 *
 * The folder is admitted only so its deletion can be reported. Live sync removes `/.builderforce` from the runtime's
 * files for it in a scoped launch exactly as it does in an unscoped one, and it now also writes the manifest file into
 * the runtime's files in a scoped launch, as an unscoped launch always did, so that matches the unscoped behaviour.
 * Paths compare exactly (`shared/projectPath.ts`), as the page does.
 */
import { isProjectAncestor, sameProjectPath } from '../../shared/projectPath.js';
import type { ReadScope } from './readScope.js';

export function changeInScope(path: string, scope: Pick<ReadScope, 'includes'> | undefined, manifestRel: string | undefined): boolean {
  if (manifestRel !== undefined && (sameProjectPath(path, manifestRel) || isProjectAncestor(path, manifestRel))) return true;
  return !scope || scope.includes(path);
}
