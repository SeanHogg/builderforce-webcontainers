/**
 * The shell scripts that start a program inside a container. `/.bf` is the engine's helper directory there: a static
 * BusyBox, so an image needs no shell of its own. Every value is quoted; none is ever read as shell text.
 */
import { quote } from '../node/childInvocation.js';
import type { GuestUser } from './guestUser.js';

const BUSYBOX = '/.bf/busybox';
const SHELL = '/.bf/sh';
const DEFAULT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
const VARIABLE_NAME = /^[^=\0]+$/;

export interface GuestCommand {
  argv: readonly string[];
  env: Readonly<Record<string, string>>;
  workingDir?: string;
  user: GuestUser;
}

export function guestScript({ argv, env, workingDir, user }: GuestCommand): string {
  if (argv.length === 0) throw new Error('The image names no command to run; give the service one.');
  const variables = Object.entries({ PATH: DEFAULT_PATH, HOME: user.home, ...env }).filter(([name]) => VARIABLE_NAME.test(name));
  const words = [...argv, ...variables.map(([name, value]) => `${name}=${value}`)];
  if (words.some((word) => word.includes('\0'))) throw new Error('A command or variable contains a NUL character.');
  const program = ['exec', BUSYBOX, 'env', '-i', ...variables.map(([name, value]) => quote(`${name}=${value}`)), ...argv.map(quote)].join(' ');
  const directory = quote(workingDir || '/');
  return [
    `${BUSYBOX} mkdir -p ${directory}`,
    `cd ${directory} || exit 126`,
    user.name === undefined ? program : `exec ${BUSYBOX} su -p -s ${SHELL} -c ${quote(program)} ${quote(user.name)}`,
    '',
  ].join('\n');
}

/** Lines of `name path` for the guest: the volumes to mount. Names and paths were validated with the manifest. */
export const mountTable = (volumes: Readonly<Record<string, string>>): string => Object.entries(volumes).map(([name, path]) => `${name} ${path}\n`).join('');
