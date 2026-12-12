import type { ConsoleCommand } from '../context';

export const quit: ConsoleCommand = {
  summary: 'Close the launcher and the browser, and leave',
  usage: 'quit',
  async run({ quit }) {
    quit();
  },
};
