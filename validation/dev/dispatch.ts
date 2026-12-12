// Parsing and dispatch of one console line. Pure: the command table and the context are passed in.

export interface Command<Ctx> {
  summary: string;
  usage: string;
  /** Returns text to print, or nothing. A thrown Error is printed by the dispatcher as the command's failure. */
  run(ctx: Ctx, args: string[]): Promise<string | void>;
}

export type CommandTable<Ctx> = Record<string, Command<Ctx>>;

/** Splits a line on whitespace; "double" and 'single' quotes keep spaces inside one token (paths with spaces). */
export function tokenize(line: string): string[] {
  const tokens: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let match = pattern.exec(line); match; match = pattern.exec(line)) tokens.push(match[1] ?? match[2] ?? match[3]!);
  return tokens;
}

export type DispatchOutcome = { kind: 'empty' } | { kind: 'unknown'; message: string } | { kind: 'ran'; output?: string } | { kind: 'failed'; message: string };

/** Words that mean another command, resolved here once so the table has no duplicate entries. */
const ALIASES: Record<string, string> = { '?': 'help', cls: 'clear' };

/** The table key a typed command word means: one optional leading "/" is dropped, and `?` is `help`. */
export function commandKey(word: string): string {
  const bare = (word.startsWith('/') ? word.slice(1) : word).toLowerCase();
  return Object.hasOwn(ALIASES, bare) ? ALIASES[bare]! : bare;
}

export async function dispatch<Ctx>(table: CommandTable<Ctx>, ctx: Ctx, line: string): Promise<DispatchOutcome> {
  const [name, ...args] = tokenize(line);
  if (name === undefined) return { kind: 'empty' };
  const key = commandKey(name);
  const command = Object.hasOwn(table, key) ? table[key] : undefined;
  if (!command) return { kind: 'unknown', message: `Unknown command "${name}". Type /help for the commands.` };
  try {
    const output = await command.run(ctx, args);
    return output === undefined ? { kind: 'ran' } : { kind: 'ran', output };
  } catch (error) {
    return { kind: 'failed', message: `${name}: ${error instanceof Error ? error.message : String(error)}` };
  }
}
