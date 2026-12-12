import type { ConsoleCommand } from '../context';

/** Clears the screen (2J), the scrollback (3J) and homes the cursor: works in Windows Terminal and VS Code. */
const CLEAR_SEQUENCE = '\x1b[2J\x1b[3J\x1b[H';

export const clear: ConsoleCommand = {
  summary: 'Clear the screen and scrollback (also: cls); --history forgets the typed lines too',
  usage: 'clear [--history]',
  async run({ write, clearHistory }, args) {
    const unknown = args.find((a) => a !== '--history');
    if (unknown !== undefined) throw new Error(`usage: clear [--history] (got "${unknown}")`);
    write(CLEAR_SEQUENCE);
    if (args.includes('--history')) clearHistory();
  },
};
