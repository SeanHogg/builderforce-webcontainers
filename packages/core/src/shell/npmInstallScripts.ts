/**
 * `npm install`'s opt-in to install scripts, over the runtime's own shell: a
 * script is `bfsh -c <script>` in the package directory with npm's lifecycle
 * environment, run as an ordinary process of this runtime. Off by default (the
 * installer's `scripts: 'skip'`); on with `--no-ignore-scripts`,
 * `--ignore-scripts=false` or `npm_config_ignore_scripts=false`, as npm spells
 * its own setting. `--scripts-allow=a,b` (or `npm_config_scripts_allow`) limits it to named packages.
 */
import { join } from '../paths.js';
import type { InstallOptions } from '../installer/install.js';
import type { ScriptRunner } from '../installer/installScripts.js';
import { binDirectories } from '../system/commands.js';
import type { CommandContext } from './context.js';
import type { JobInput, Shell } from './exec.js';

export interface ScriptFlags {
  flags: ReadonlySet<string>;
  values: Readonly<Record<string, string>>;
}

export const wantsInstallScripts = (ctx: Pick<CommandContext, 'env'>, { flags, values }: ScriptFlags): boolean =>
  flags.has('no-ignore-scripts') || values['ignore-scripts'] === 'false' || (!flags.has('ignore-scripts') && values['ignore-scripts'] !== 'true' && ctx.env.npm_config_ignore_scripts === 'false');

/** The installer options for install scripts: nothing unless asked for. */
export function installScriptOptions(ctx: CommandContext, shell: Shell, input: JobInput, given: ScriptFlags): Partial<InstallOptions> {
  if (!wantsInstallScripts(ctx, given)) return {};
  const allow = (given.values['scripts-allow'] ?? ctx.env.npm_config_scripts_allow ?? '').split(',').map((name) => name.trim()).filter(Boolean);
  return { scripts: 'run', ...installScriptRunner(ctx, shell, input), scriptAllowlist: allow.length ? allow : undefined };
}

/**
 * How an install script runs (`bfsh -c <script>` in the package directory with npm's lifecycle environment) and where
 * its output goes. The ONE runner: `npm install` and `pnpm install` (which chooses its own allowlist) both use it.
 */
export function installScriptRunner(ctx: CommandContext, shell: Shell, input: JobInput): Pick<InstallOptions, 'scriptRunner' | 'onScriptOutput'> {
  const scriptRunner: ScriptRunner = ({ package: id, stage, command, cwd, onOutput }) => {
    const [name = '', version = ''] = id.split(/(?<=.)@/);
    const child = shell.fork({
      cwd,
      env: {
        PATH: [...binDirectories(cwd), ctx.env.PATH ?? ''].filter(Boolean).join(':'),
        npm_lifecycle_event: stage,
        npm_lifecycle_script: command,
        npm_command: 'install',
        npm_package_name: name,
        npm_package_version: version,
        npm_package_json: join(cwd, 'package.json'),
        INIT_CWD: ctx.cwd,
        NODE: '/usr/local/bin/node',
      },
    });
    const text = (chunk: string | Uint8Array) => (typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk));
    return child.exec(command, { stdout: (chunk) => onOutput('stdout', text(chunk)), stderr: (chunk) => onOutput('stderr', text(chunk)), isTerminal: false }, input, ctx.signal);
  };
  return {
    scriptRunner,
    onScriptOutput: (id, stream, data) => (stream === 'stdout' ? ctx.io.stdout(data) : ctx.io.stderr(data)),
  };
}
