/**
 * How a `child_process` call becomes a system spawn: the shell wrapper, the
 * environment and the quoting. Shared by the asynchronous children
 * (childProcess.ts) and the synchronous ones (syncChild.ts), so there is one
 * owner of what `spawn(cmd, args, { shell })` means.
 */
export interface InvocationOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  shell?: boolean | string;
}

export const quote = (arg: string): string => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`);

/** The program and arguments a spawn runs: `shell` wraps the command line in `bfsh -c`. */
export function invocationOf(command: string, args: string[], options: Pick<InvocationOptions, 'shell'>): [file: string, argv: string[]] {
  return options.shell ? ['bfsh', ['-c', [command, ...args].join(' ')]] : [command, args];
}

/** The child's environment: the options' (or the parent's) variables, stringified, undefined dropped. */
export function childEnv(options: Pick<InvocationOptions, 'env'>, parent: () => Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(options.env ?? parent())) if (v !== undefined) env[k] = String(v);
  return env;
}
