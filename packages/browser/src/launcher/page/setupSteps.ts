/**
 * The manifest's `setup` steps: command lines run once, in order, BEFORE the services start,
 * through the runtime's own spawn path (`runtime.run` — the one every service uses, so the same
 * shield, file system and package CDN apply). The first step that cannot be read, cannot start,
 * or exits non-zero stops the launch (fail-fast): later steps do not run and the services never
 * start. Each step's output goes to the launcher as a `setup` report, which writes it under the
 * diagnostics folder (`paths.diagnostics`) — this module only reports; it writes no file.
 */
import { setupCommandOf } from '@seanhogg/builderforce-webcontainers-core/manifest';
import type { PreviewRuntime } from '../../runtimeOptions.js';
import type { LauncherReport } from '../protocol.js';

/** The most output lines one step reports (the last ones: a failure's reason is at the end). */
export const MAX_SETUP_OUTPUT_LINES = 500;

export interface SetupFailure {
  /** Zero-based position of the step. */
  index: number;
  command: string;
  /** The exit code; -1 when the line could not be read or the process could not start. */
  exitCode: number;
  reason: string;
}

export type SetupResult = { ok: true } | { ok: false; failure: SetupFailure };

export interface SetupProgress {
  /** A step is about to run (`index` of `total`, zero-based). */
  starting(index: number, total: number, command: string): void;
}

async function collect(process: { combinedOutput: ReadableStream<string> }): Promise<string[]> {
  const reader = process.combinedOutput.getReader();
  let text = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += value;
  }
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.slice(-MAX_SETUP_OUTPUT_LINES);
}

/** Run `steps` in order on `runtime`; report each outcome through `report`. */
export async function runSetupSteps(
  steps: readonly string[],
  runtime: Pick<PreviewRuntime, 'run'>,
  report: (report: LauncherReport) => void,
  progress?: SetupProgress,
): Promise<SetupResult> {
  for (const [index, command] of steps.entries()) {
    progress?.starting(index, steps.length, command);
    const parsed = setupCommandOf(command);
    // `alreadyReported`: the step's own `setup` report went out (it ran); otherwise this failure is its only one.
    const fail = (exitCode: number, reason: string, alreadyReported = false): SetupResult => {
      if (!alreadyReported) report({ kind: 'setup', subject: command, lines: [], exitCode });
      report({ kind: 'error', subject: command, text: `Setup step ${index + 1} of ${steps.length} failed: ${reason}` });
      return { ok: false, failure: { index, command, exitCode, reason } };
    };
    if (!parsed) return fail(-1, 'The command line cannot be read.');
    let lines: string[];
    let exitCode: number;
    try {
      const process = runtime.run(parsed.command, parsed.args);
      [lines, exitCode] = await Promise.all([collect(process), process.wait()]);
    } catch (error) {
      return fail(-1, error instanceof Error ? error.message : String(error));
    }
    report({ kind: 'setup', subject: command, lines, exitCode });
    if (exitCode !== 0) return fail(exitCode, `It exited with code ${exitCode}.`, true);
  }
  return { ok: true };
}
