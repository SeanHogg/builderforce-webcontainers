/** The image's `USER`, read against its own `/etc/passwd` and `/etc/group` as Docker does. */
import { resolveInRootfs, type RootFs } from './layers.js';

export interface GuestUser {
  /** The passwd name; absent for root, which needs no switch. */
  name?: string;
  uid: number;
  gid: number;
  home: string;
}

export type GuestUserChoice = { ok: true; user: GuestUser } | { ok: false; reason: string };

const ROOT: GuestUser = { uid: 0, gid: 0, home: '/root' };

function recordsOf(rootfs: RootFs, path: string): string[][] {
  const entry = rootfs.get(resolveInRootfs(rootfs, path));
  return entry?.type === 'file' ? new TextDecoder().decode(entry.data).split('\n').filter(Boolean).map((line) => line.split(':')) : [];
}

/** `USER[:GROUP]`, each a name or a number. A user the image does not list, or a group that is not its own, is refused: the switch would be wrong. */
export function resolveGuestUser(rootfs: RootFs, spec: string | undefined): GuestUserChoice {
  if (!spec) return { ok: true, user: ROOT };
  const [wanted = '', group] = spec.split(':');
  const record = recordsOf(rootfs, 'etc/passwd').find(([name, , uid]) => name === wanted || uid === wanted);
  if (!record) {
    if (Number(wanted) === 0 || wanted === 'root') return { ok: true, user: ROOT };
    return { ok: false, reason: `The image runs as user "${wanted}", which its /etc/passwd does not list.` };
  }
  const [name = '', , uid, gid, , home] = record;
  if (group !== undefined && group !== gid && recordsOf(rootfs, 'etc/group').find(([groupName]) => groupName === group)?.[2] !== gid) {
    return { ok: false, reason: `The image runs as "${spec}", and "${group}" is not the main group of "${name}".` };
  }
  const user = { uid: Number(uid), gid: Number(gid), home: home || '/' };
  return { ok: true, user: user.uid === 0 ? user : { ...user, name } };
}
