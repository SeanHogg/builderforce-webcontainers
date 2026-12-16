/**
 * The `pnpm` command line, read as pnpm reads it, into what to do. Pure: no file system.
 *
 * - `--dir <d>` / `--dir=<d>` / `-C <d>` / `-C<d>`: where the command runs (resolved against the cwd by the caller),
 *   before or after the subcommand (for `run`/`exec`/a script: before the script or command name only, since what
 *   follows it is the script's).
 * - `install` / `i`: repeatable `--filter <sel>` / `--filter=<sel>` / `-F <sel>`, `--frozen-lockfile`
 *   (`--no-frozen-lockfile`), `--ignore-scripts`, `--prod` / `-P` / `--production`, `--prefer-offline` (accepted, no
 *   effect: the installer already prefers the lock and its cache). `--filter` may also come before `install`.
 * - `run <script> [args]` / `run-script`, `exec <command> [args]`, and the `pnpm <script>` shorthand.
 * - everything else (`add`, `remove`, `dlx`, `test`, …) goes to the npm translation with its arguments as they are.
 *
 * An option this front end does not know is an error that names it: it is never read as a package or a selector.
 */

export interface PnpmInstall {
  kind: 'install';
  dir?: string;
  filters: string[];
  frozenLockfile: boolean;
  ignoreScripts: boolean;
  prod: boolean;
  /** `pnpm install <pkg>`: added, as `pnpm add` (pnpm itself refuses; this runtime always accepted it). */
  operands: string[];
}

export type PnpmPlan =
  | PnpmInstall
  | { kind: 'version' }
  | { kind: 'run'; dir?: string; script?: string; args: string[] }
  | { kind: 'exec'; dir?: string; args: string[] }
  /** Any other subcommand, or a script name: `args` go to the npm translation (`translate`). */
  | { kind: 'other'; dir?: string; args: string[] }
  | { kind: 'error'; message: string };

const DIR_FLAGS = new Set(['--dir', '-C']);
const FILTER_FLAGS = new Set(['--filter', '-F']);
const INSTALL = new Set(['install', 'i']);
const RUN = new Set(['run', 'run-script']);

/** `--name=value` → `['--name', 'value']`; `-Cdir` / `-Fsel` → `['-C', 'dir']`; else undefined. */
function inlineValue(arg: string): [string, string] | undefined {
  const eq = /^(--[\w-]+)=(.*)$/s.exec(arg);
  if (eq) return [eq[1]!, eq[2]!];
  if (/^-[CF]./.test(arg)) return [arg.slice(0, 2), arg.slice(2)];
  return undefined;
}

interface Cursor {
  args: readonly string[];
  at: number;
  dir?: string;
  filters: string[];
}

/**
 * Read one option at `cursor.at` among those every position accepts (`--dir`, `--filter`). Returns false when `arg` is
 * not one of them, else consumes it (and its value) and returns true, or an error message when the value is missing.
 */
function takeGlobal(cursor: Cursor): boolean | string {
  const arg = cursor.args[cursor.at]!;
  const [flag, inline] = inlineValue(arg) ?? [arg, undefined];
  const isDir = DIR_FLAGS.has(flag);
  if (!isDir && !FILTER_FLAGS.has(flag)) return false;
  const value = inline ?? cursor.args[cursor.at + 1];
  if (value === undefined || (inline === undefined && value.startsWith('-'))) return `${flag} needs a value`;
  cursor.at += inline === undefined ? 2 : 1;
  if (isDir) cursor.dir = value;
  else cursor.filters.push(value);
  return true;
}

const isOption = (arg: string) => arg.startsWith('-') && arg !== '-';

export function parsePnpmArgs(args: readonly string[]): PnpmPlan {
  const cursor: Cursor = { args, at: 0, filters: [] };
  // Options before the subcommand.
  while (cursor.at < args.length && isOption(args[cursor.at]!)) {
    const arg = args[cursor.at]!;
    if (arg === '-v' || arg === '--version') return { kind: 'version' };
    if (arg === '--') break;
    const taken = takeGlobal(cursor);
    if (typeof taken === 'string') return { kind: 'error', message: taken };
    if (!taken) return { kind: 'error', message: `unknown option "${arg}"` };
  }
  const sub = args[cursor.at];
  if (sub === undefined || INSTALL.has(sub)) {
    cursor.at += sub === undefined ? 0 : 1;
    return parseInstall(cursor);
  }
  if (cursor.filters.length) return { kind: 'error', message: `--filter is supported with install only, not "${sub}"` };
  cursor.at++;
  if (RUN.has(sub) || sub === 'exec') {
    // Options before the script (or command) name; everything after it is the script's.
    while (cursor.at < args.length && isOption(args[cursor.at]!) && args[cursor.at] !== '--') {
      const arg = args[cursor.at]!;
      const taken = takeGlobal(cursor);
      if (typeof taken === 'string') return { kind: 'error', message: taken };
      if (!taken) return { kind: 'error', message: `unknown option "${arg}" for ${sub}` };
      if (cursor.filters.length) return { kind: 'error', message: `--filter is supported with install only, not "${sub}"` };
    }
    if (args[cursor.at] === '--') cursor.at++;
    const rest = args.slice(cursor.at);
    if (sub === 'exec') return rest.length ? { kind: 'exec', dir: cursor.dir, args: rest } : { kind: 'error', message: 'exec needs a command' };
    const [script, ...scriptArgs] = rest;
    return { kind: 'run', dir: cursor.dir, script, args: scriptArgs[0] === '--' ? scriptArgs.slice(1) : scriptArgs };
  }
  // Any other subcommand keeps its own arguments; `--dir` / `-C` are pnpm's wherever they appear before `--`.
  const rest: string[] = [];
  while (cursor.at < args.length) {
    const arg = args[cursor.at]!;
    if (arg === '--') {
      rest.push(...args.slice(cursor.at));
      break;
    }
    const taken = isOption(arg) ? takeGlobal(cursor) : false;
    if (typeof taken === 'string') return { kind: 'error', message: taken };
    if (cursor.filters.length) return { kind: 'error', message: `--filter is supported with install only, not "${sub}"` };
    if (taken) continue;
    rest.push(arg);
    cursor.at++;
  }
  return { kind: 'other', dir: cursor.dir, args: [sub, ...rest] };
}

function parseInstall(cursor: Cursor): PnpmPlan {
  const plan: PnpmInstall = { kind: 'install', filters: cursor.filters, frozenLockfile: false, ignoreScripts: false, prod: false, operands: [] };
  const { args } = cursor;
  while (cursor.at < args.length) {
    const arg = args[cursor.at]!;
    if (!isOption(arg)) {
      plan.operands.push(arg);
      cursor.at++;
      continue;
    }
    const taken = takeGlobal(cursor);
    if (typeof taken === 'string') return { kind: 'error', message: taken };
    if (taken) continue;
    cursor.at++;
    if (arg === '--frozen-lockfile') plan.frozenLockfile = true;
    else if (arg === '--no-frozen-lockfile') plan.frozenLockfile = false;
    else if (arg === '--ignore-scripts') plan.ignoreScripts = true;
    else if (arg === '--prod' || arg === '--production' || arg === '-P') plan.prod = true;
    else if (arg === '--prefer-offline') continue;
    else return { kind: 'error', message: `unknown option "${arg}" for install` };
  }
  plan.dir = cursor.dir;
  return plan;
}
