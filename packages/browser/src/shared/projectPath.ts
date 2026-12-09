/**
 * How the launcher compares project-relative paths, shared by the server (`launcher/server/changeScope.ts`) and the
 * page (`launcher/page/manifestWatch.ts`) so they cannot disagree: slashes are normalised and nothing else. The case is
 * the disk's: `LaunchInfo.manifestRel` is built from the file's real on-disk path, which is the case the project watch
 * reports, so an exact comparison is right and a different case is a different path.
 */
export const normalizeProjectPath = (path: string): string => path.replace(/\\/g, '/');

export const sameProjectPath = (a: string, b: string): boolean => normalizeProjectPath(a) === normalizeProjectPath(b);

/** Whether `ancestor` is a folder `path` lies under (both project-relative). */
export const isProjectAncestor = (ancestor: string, path: string): boolean => {
  const folder = normalizeProjectPath(ancestor);
  return folder !== '' && normalizeProjectPath(path).startsWith(`${folder}/`);
};
