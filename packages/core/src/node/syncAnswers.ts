/**
 * Synchronous child commands whose whole answer is already known in-process, so
 * they work on a host that is not cross-origin isolated (no blocking on another
 * Worker needed). Only pure, side-effect-free queries belong here: today the
 * package managers' `config get registry`, which tools run through `execSync` to
 * learn where to download from (Next.js does, before fetching its WebAssembly SWC).
 * Anything else still needs a real synchronous child (syncChild.ts).
 */
import { configValue } from '../installer/configValue.js';

const MANAGERS = new Set(['npm', 'pnpm', 'yarn']);
/** Flags that do not change what `config get` prints. */
const IGNORED_FLAGS = new Set(['--no-workspaces', '--workspaces=false', '--no-workspace']);
/** A plain command line: words only, nothing a shell would interpret. */
const PLAIN = /^[\w@%+=:,./ -]+$/;

export interface SyncAnswerContext {
  env: Record<string, string | undefined>;
  /** The system's configured registry, if any. */
  registry?: string;
}

/** The stdout of a known pure command line, or undefined when it needs a real child. */
export function answerSync(commandLine: string, context: SyncAnswerContext): string | undefined {
  if (!PLAIN.test(commandLine)) return undefined;
  const words = commandLine.trim().split(/\s+/).filter((word) => !IGNORED_FLAGS.has(word));
  const [manager, verb, action, key, ...rest] = words;
  if (!manager || !MANAGERS.has(manager) || verb !== 'config' || action !== 'get' || !key || rest.length) return undefined;
  const value = configValue(key, context);
  return value === undefined ? undefined : `${value}\n`;
}
