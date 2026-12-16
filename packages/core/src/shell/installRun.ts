/**
 * What every install command of the shell (`npm install`, `npx`'s scratch install, `pnpm install` in a workspace)
 * shares: the installer options that come from the runtime and the user's config (registry, `.npmrc`, cache,
 * gunzip, code scanner, abort signal, the progress line), and how the result is reported (warnings, the
 * `added N packages … in Ns` summary, an error line, Ctrl-C as 130).
 */
import { join } from '../paths.js';
import type { InstallOptions } from '../installer/install.js';
import { readNpmConfig } from '../installer/npmrc.js';
import { hostNow } from '../node/hostClock.js';
import { isBrokenPipe } from '../system/signals.js';
import type { CommandContext } from './context.js';

/** The installer options the runtime supplies for an install whose config (`.npmrc`) is read from `dir`. */
export function installEnvironment(ctx: CommandContext, dir: string): Omit<InstallOptions, 'cwd'> {
  // User file first, then the project's: later files win, as with npm.
  const npmrc = readNpmConfig(ctx.fs, [join(ctx.env.HOME ?? '/home/user', '.npmrc'), join(dir, '.npmrc')], ctx.env);
  return {
    fs: ctx.fs,
    fetch: (url, init) => ctx.system.fetch(url, init as RequestInit),
    registry: ctx.env.npm_config_registry ?? npmrc.registry ?? ctx.system.registry,
    npmrc,
    cache: ctx.system.packageCache,
    gunzip: ctx.system.gunzip,
    scanner: ctx.system.scanner,
    onScanIncomplete: ctx.system.onScanIncomplete,
    signal: ctx.signal,
    onProgress: ctx.io.isTerminal ? (p) => p.phase === 'fetch' && ctx.io.stdout(`\r\x1b[Kfetching ${p.done}/${p.total} ${p.package ?? ''}`) : undefined,
  };
}

/** What an install reports when it is done. */
export interface InstallTotals {
  added: number;
  removed: number;
  total: number;
  warnings: readonly string[];
}

/** Run `work`, then report it as `tool` (`npm`, `pnpm`) does; the exit code. */
export async function reportInstall(ctx: CommandContext, tool: string, work: () => Promise<InstallTotals>): Promise<number> {
  const started = hostNow();
  const progress = ctx.io.isTerminal;
  try {
    const result = await work();
    if (progress) ctx.io.stdout('\r\x1b[K');
    for (const warning of result.warnings) ctx.io.stderr(`${tool} warn ${warning}\n`);
    const seconds = ((hostNow() - started) / 1000).toFixed(1);
    const parts = [result.added && `added ${result.added} package${result.added === 1 ? '' : 's'}`, result.removed && `removed ${result.removed} package${result.removed === 1 ? '' : 's'}`].filter(Boolean);
    ctx.io.stdout(`\n${parts.length ? parts.join(', ') : 'up to date'}, audited ${result.total + 1} packages in ${seconds}s\n`);
    return 0;
  } catch (error) {
    if (isBrokenPipe(error)) throw error; // its reader exited: SIGPIPE, not an install failure
    if (progress) ctx.io.stdout('\r\x1b[K');
    if (ctx.signal.aborted) return 130;
    ctx.io.stderr(`${tool} error ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
