import type { ConsoleCommand } from '../context';

export const url: ConsoleCommand = {
  summary: 'The launcher URL, including its token',
  usage: 'url',
  async run({ session }) {
    if (!session.active) throw new Error('nothing is launched: use "launch <name|path>" first');
    return session.active.started.launcher.url;
  },
};
