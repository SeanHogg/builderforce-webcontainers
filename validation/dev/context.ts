// What every console command receives.
import type { CaTrust } from '../lib/caTrust';
import type { Command, CommandTable } from './dispatch';
import type { Session } from './session';

export interface ConsoleContext {
  session: Session;
  /** The registered commands (for `help`). */
  table: CommandTable<ConsoleContext>;
  /** Re-run the build script with extra arguments; resolves with its exit code. */
  build(extraArgs: readonly string[]): Promise<number>;
  /** The output stream the console writes raw text (escape sequences) to. */
  write(text: string): void;
  /** Forgets the lines typed at the prompt (a no-op outside the interactive prompt). */
  clearHistory(): void;
  /** Asks a y/N question through the console's one readline; false when there is no prompt (a one-shot run). */
  confirm(question: string): Promise<boolean>;
  /** The persistent launcher CA's trust status, and the means to trust it. */
  caTrust: CaTrust;
  /** Opens a URL in the system browser. */
  openExternal(url: string): Promise<void>;
  /** Ends the console after the current command. */
  quit(): void;
  /** Scenario timeout for `check`. */
  timeoutMs: number;
  /** Aborted by Ctrl+C during a one-shot run: `check` stops and closes its launcher. */
  signal?: AbortSignal;
  /** The process exit code of a one-shot run; a failing `check` sets it to 1. */
  exitCode: number;
}

export type ConsoleCommand = Command<ConsoleContext>;
