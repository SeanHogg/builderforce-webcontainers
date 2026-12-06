/**
 * Each application service's own HOME and temporary directory. An application process writes only inside its service directory
 * (fsScope.ts), so a tool that caches under `~/.cache` or writes to `os.tmpdir()` would have nowhere to write. Each service gets a
 * private directory under the platform's `/.bfwc/home`, granted like a Worker's state (`FsScopes.grantState`): that service's own
 * processes read and write it, and every other process is refused `fs.protected_path` and cannot see it.
 */

/** Where the private homes live: inside a platform path, so nothing but a grant makes one writable. */
export const PRIVATE_HOMES = '/.bfwc/home';

/** The temporary directory inside a home. */
export const PRIVATE_TMP = 'tmp';

/** One path segment for an id: `/` and `.` encoded too, so no id is `..` or names another's directory. */
const segment = (id: string) => encodeURIComponent(id).replace(/\./g, '%2E');

/** The private home of one service: one directory per (application, service). */
export function privateHomeOf(context: { applicationId: string; serviceId: string }): string {
  return `${PRIVATE_HOMES}/${segment(context.applicationId)}/${segment(context.serviceId)}`;
}

/** The environment that points a process at `home`: `HOME`, and `TMPDIR`/`TMP`/`TEMP` at its `tmp`. */
export function privateHomeEnv(home: string): Record<string, string> {
  const tmp = `${home}/${PRIVATE_TMP}`;
  return { HOME: home, TMPDIR: tmp, TMP: tmp, TEMP: tmp };
}
