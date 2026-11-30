/**
 * The command text of a parsed list, rebuilt from its tokens: what `jobs`
 * prints after the status (`[1]  Running    sleep 5 &`). Whitespace is
 * normalised, `;` stands for a newline, and here-document bodies are omitted.
 */
import type { Token } from './tokenize.js';

export function commandText(tokens: readonly Token[]): string {
  let out = '';
  for (const token of tokens) {
    if (token.type === 'heredoc') continue;
    // A newline is a `;`, unless the text already ends one (blank lines, `a;` then a newline) or just opened a group.
    if (token.type === 'op' && token.op === '\n' && (out === '' || out.endsWith(';') || out.endsWith('('))) continue;
    const text = token.type === 'word' ? token.raw : token.op === '\n' ? ';' : token.op;
    const glue = text === ';' || text === ')' || out === '' || out.endsWith('(');
    out += glue ? text : ' ' + text;
  }
  return out;
}
