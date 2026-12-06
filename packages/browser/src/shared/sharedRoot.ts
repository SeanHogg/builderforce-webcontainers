/**
 * What every service shares at the workspace root, read-only: the installs' output and the manifests and configs every
 * service resolves against. ONE list, for the two places that must agree: the page's views (node/fsScope.ts), which let
 * a process read these and nothing else outside its service, and the launcher's project read (launcher/server/readScope.ts),
 * which reads exactly what some view can see.
 */

/** Read-only to applications, relative to the workspace root: what installs write and every service resolves. */
export const SHARED_DEPENDENCIES: readonly string[] = Object.freeze([
  'node_modules',
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
]);

/** Files directly in the workspace root shared read-only by name: the TypeScript configs services extend. */
export const SHARED_NAME_PATTERNS: readonly RegExp[] = Object.freeze([/^tsconfig(?:\..*)?\.json$/]);

/** Whether `name`, an entry directly in the workspace root, is shared with every service. */
export function isSharedRootName(name: string): boolean {
  return SHARED_DEPENDENCIES.includes(name) || SHARED_NAME_PATTERNS.some((pattern) => pattern.test(name));
}
