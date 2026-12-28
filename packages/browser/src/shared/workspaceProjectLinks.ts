/**
 * The pnpm workspace projects a directory links with `workspace:` specs (`"@acme/ui": "workspace:*"`), resolved as
 * pnpm resolves them: through the `pnpm-workspace.yaml` at or above the directory, its `packages` globs, and the
 * project of that name. ONE resolution, shared by the launcher server (which reads the linked projects with their
 * service: `launcher/server/linkedRoots.ts`, over a contained reader of the project on disk) and the page's process
 * views (which let the service read them, as a `link:` target: `node/linkedPackages.ts`, over the VFS), so a scoped
 * service is never granted a directory the server did not read. Builderforce's `frontend/next.config.js` reads
 * `../packages/<x>/src` and `dist` straight from the linked projects.
 *
 * `localLinks.ts` stays pure (no I/O) and so cannot see the workspace's project list; this reads it with core's own
 * workspace reader (`findWorkspaceRoot`, `parsePnpmWorkspace`, `workspaceProjects`, `workspaceDependencies`), so the
 * views, the server and the installer agree on what a `workspace:` dependency is. Paths are absolute in the reader's
 * space (the server's reader puts the project root at `/`). The projects of a workspace are read once per resolver.
 * A workspace file or manifest that cannot be read is reported through `onWarning`, and then grants nothing.
 */
import {
  findWorkspaceRoot, join, parsePnpmWorkspace, PNPM_WORKSPACE_FILE, workspaceDependencyIndex, workspaceProjects,
  type WorkspaceProject, type WorkspaceReader,
} from '@seanhogg/builderforce-webcontainers-core';

/** `dir` → the directories of the workspace projects it depends on (none when it is not a project of a pnpm workspace). */
export type WorkspaceLinkResolver = (dir: string) => string[];

export function workspaceLinkResolver(fs: WorkspaceReader, onWarning: (message: string) => void = () => undefined): WorkspaceLinkResolver {
  const byRoot = new Map<string, ReturnType<typeof workspaceDependencyIndex>>();
  const projectsOf = (root: string) => {
    const cached = byRoot.get(root);
    if (cached) return cached;
    let projects: WorkspaceProject[];
    const file = join(root, PNPM_WORKSPACE_FILE);
    try {
      projects = workspaceProjects(fs, root, parsePnpmWorkspace(fs.readText(file) ?? '', file).packages);
    } catch (error) {
      onWarning(`${file}: its projects could not be read (${(error as Error).message}); workspace: dependencies are not readable from the services in it.`);
      projects = [];
    }
    const index = workspaceDependencyIndex(projects);
    byRoot.set(root, index);
    return index;
  };
  return (dir) => {
    let root: string | undefined;
    try {
      root = findWorkspaceRoot(fs, dir);
    } catch (error) {
      onWarning(`${dir}: the pnpm workspace above it could not be looked up (${(error as Error).message}); its workspace: dependencies are not readable from it.`);
      return [];
    }
    if (root === undefined) return [];
    const projects = projectsOf(root);
    const project = projects.byDir.get(dir);
    return project ? projects.dependenciesOf(project).map((linked) => linked.dir) : [];
  };
}
