import type { ConsoleCommand } from '../context';

export const stopall: ConsoleCommand = {
  summary: 'Stop every service',
  usage: 'stopall',
  async run({ session }) {
    await session.environment.stopAll();
    return 'stopall: done';
  },
};
