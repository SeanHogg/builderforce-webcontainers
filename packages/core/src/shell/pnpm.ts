/**
 * `pnpm`, in-process in the shell. Its command line is read by pnpmArgs.ts; then:
 *
 * - `--dir <d>` / `-C <d>`: the command runs in `<d>` (against the cwd).
 * - `install` in a pnpm workspace (a `pnpm-workspace.yaml` at or above the directory): the workspace install
 *   (installer/workspaceInstall.ts) over the selected projects, from the root's pnpm-lock.yaml. Outside a workspace,
 *   and for `pnpm install <pkg>`, the npm translation as before, except under `--frozen-lockfile`, which is never
 *   dropped: a lone project with a pnpm-lock.yaml installs as a workspace of one, and one without a lock fails.
 * - `run <script>`, `exec <command>`: npm's script runner and npx, in the directory.
 * - anything else: the npm translation (packageManagers.ts), in the directory.
 */
import { findWorkspaceRoot } from '../installer/pnpmWorkspace.js';
import { installWorkspace } from '../installer/workspaceInstall.js';
import { join } from '../paths.js';
import { resolvePath, type CommandContext } from './context.js';
import type { JobInput, Shell } from './exec.js';
import { npmCommand, npxCommand } from './npm.js';
import { runTranslated } from './packageManagers.js';
import { installEnvironment, reportInstall } from './installRun.js';
import { installScriptRunner } from './npmInstallScripts.js';
import { parsePnpmArgs, type PnpmInstall } from './pnpmArgs.js';

function fail(ctx: CommandContext, message: string): number {
  ctx.io.stderr(`pnpm: ${message}\n`);
  return 1;
}

async function install(ctx: CommandContext, shell: Shell, input: JobInput, plan: PnpmInstall): Promise<number> {
  const workspaceRoot = findWorkspaceRoot(ctx.fs, ctx.cwd);
  if (plan.operands.length && plan.frozenLockfile) return fail(ctx, '--frozen-lockfile cannot add packages: run pnpm install without package names');
  // --frozen-lockfile is never dropped: a lone project with a pnpm-lock.yaml is a workspace of one (importer `.`).
  const standalone = !workspaceRoot && plan.frozenLockfile;
  if (standalone && !ctx.fs.isFile(join(ctx.cwd, 'pnpm-lock.yaml'))) return fail(ctx, `--frozen-lockfile needs a pnpm-lock.yaml: there is none in ${ctx.cwd}`);
  const root = workspaceRoot ?? (standalone ? ctx.cwd : undefined);
  if (!root || plan.operands.length) {
    if (plan.filters.length) return fail(ctx, root ? '--filter with package names: use pnpm add in the project instead' : `--filter needs a pnpm workspace: no pnpm-workspace.yaml at or above ${ctx.cwd}`);
    const flags = [...(plan.prod ? ['--production'] : []), ...(plan.ignoreScripts ? ['--ignore-scripts'] : [])];
    return runTranslated('pnpm', { ...ctx, args: ['install', ...plan.operands, ...flags] }, shell, input);
  }
  return reportInstall(ctx, 'pnpm', () =>
    installWorkspace({
      ...installEnvironment(ctx, root),
      ...(plan.ignoreScripts ? {} : installScriptRunner(ctx, shell, input)),
      root,
      standalone,
      from: ctx.cwd,
      filters: plan.filters,
      frozenLockfile: plan.frozenLockfile,
      ignoreScripts: plan.ignoreScripts,
      production: plan.prod,
      onProject: (project, index, total) => {
        if (ctx.io.isTerminal) ctx.io.stdout('\r\x1b[K');
        ctx.io.stdout(`${project.importer === '.' ? '. (workspace root)' : project.importer}: installing (${index + 1}/${total})\n`);
      },
    }),
  );
}

export async function pnpmCommand(ctx: CommandContext, shell: Shell, input: JobInput): Promise<number> {
  const plan = parsePnpmArgs(ctx.args);
  if (plan.kind === 'error') return fail(ctx, plan.message);
  if (plan.kind === 'version') return runTranslated('pnpm', { ...ctx, args: ['--version'] }, shell, input);
  const cwd = plan.dir === undefined ? ctx.cwd : resolvePath(ctx, plan.dir);
  if (!ctx.fs.isDirectory(cwd)) return fail(ctx, `--dir ${plan.dir}: no such directory (${cwd})`);
  const here: CommandContext = { ...ctx, cwd };
  switch (plan.kind) {
    case 'install':
      return install(here, shell, input, plan);
    case 'run':
      return npmCommand({ ...here, name: 'npm', args: plan.script === undefined ? ['run'] : ['run', plan.script, ...(plan.args.length ? ['--', ...plan.args] : [])] }, shell, input);
    case 'exec':
      return npxCommand({ ...here, name: 'npx', args: plan.args }, shell, input);
    case 'other':
      return runTranslated('pnpm', { ...here, args: plan.args }, shell, input);
  }
}
