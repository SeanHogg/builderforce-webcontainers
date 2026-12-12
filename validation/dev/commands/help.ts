import type { ConsoleCommand } from '../context';
import { formatTable } from '../format';

export const help: ConsoleCommand = {
  summary: 'This list',
  usage: 'help',
  async run({ table }) {
    const rows = formatTable(['command', 'what it does'], Object.values(table).map((c) => [`/${c.usage}`, c.summary]));
    return `${rows}\nThe leading "/" is optional; "?" is the same as /help.`;
  },
};
