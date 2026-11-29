/**
 * `fg` and `bg`: job control for commands started with `&`. A background job runs
 * from the moment it starts and never stops (there is no Ctrl-Z), so `fg` is
 * "wait for it here and return its status" and `bg` on a job that is running is
 * the message bash gives for that. A job's output goes where it was started
 * with: a job stays attached to the terminal it began on.
 */
import type { BackgroundJob, Builtin } from './builtins.js';

/** `%n`, `n`, `%%`/`%+`/`+` (the current job: the newest), `%-`/`-` (the one before it). */
export function resolveJob(spec: string | undefined, jobs: ReadonlyMap<number, BackgroundJob>): BackgroundJob | undefined {
  const ids = [...jobs.keys()].sort((a, b) => a - b);
  const name = spec?.replace(/^%/, '') ?? '';
  if (name === '' || name === '%' || name === '+') return jobs.get(ids[ids.length - 1]!);
  if (name === '-') return jobs.get(ids[ids.length - 2]!);
  return /^\d+$/.test(name) ? jobs.get(Number(name)) : undefined;
}

/** The job `ctx.args[0]` names, or the error already written to stderr. */
function jobFor(builtin: 'fg' | 'bg', args: string[], jobs: ReadonlyMap<number, BackgroundJob>, stderr: (text: string) => void): BackgroundJob | undefined {
  const job = resolveJob(args[0], jobs);
  if (!job) stderr(`bfsh: ${builtin}: ${args[0] ?? 'current'}: no such job\n`);
  return job;
}

export const fg: Builtin = async (ctx, shell) => {
  const job = jobFor('fg', ctx.args, shell.jobs, ctx.io.stderr);
  if (!job) return 1;
  const interrupted = new Promise<'interrupted'>((resolve) => {
    if (ctx.signal.aborted) resolve('interrupted');
    else ctx.signal.addEventListener('abort', () => resolve('interrupted'), { once: true });
  });
  const result = await Promise.race([job.done, interrupted]);
  return result === 'interrupted' ? 130 : result;
};

export const bg: Builtin = async (ctx, shell) => {
  const job = jobFor('bg', ctx.args, shell.jobs, ctx.io.stderr);
  if (!job) return 1;
  ctx.io.stderr(`bfsh: bg: job ${job.id} already in background\n`);
  return 0;
};
