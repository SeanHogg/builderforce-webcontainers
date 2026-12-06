/** An application's service directories (`ServiceSpec.root`, project-relative) as paths in the process host's file system. */
import { projectToBase } from '@seanhogg/builderforce-webcontainers-core';

export function serviceRootsInBase(projectRoot: string, roots: readonly string[]): string[] {
  return roots.map((dir) => projectToBase(projectRoot, dir));
}
