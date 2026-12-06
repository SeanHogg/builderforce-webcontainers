/**
 * The names a script declares as top-level functions, which Node's `vm` makes properties of the context (the script's global
 * object). The runtime's `vm` evaluates a script inside a function, where such a declaration would stay local, so it reads these
 * names first and hands each to the context (misc.ts `createVmModule`). Read by a real parser (sucrase's, through the one
 * adapter in syncTransform.ts), so regex literals, templates, comments, blocks, classes and object methods are told apart.
 */
import { topLevelFunctionDeclarations } from './syncTransform.js';

/** `code`'s top-level function names. A script the parser cannot read gets none, and `warn` hears why. */
export function topLevelFunctionNames(code: string, warn: (message: string) => void = (message) => console.warn(message)): string[] {
  try {
    return topLevelFunctionDeclarations(code);
  } catch (error) {
    // Invalid syntax is reported anyway, by running the script (eval's own SyntaxError). Valid syntax the parser refuses still
    // runs; only its function declarations stay off the context, and that is said, not hidden.
    warn(`vm: could not read the script's top-level declarations (${error instanceof Error ? error.message : String(error)}); functions it declares are not put on the context.`);
    return [];
  }
}
