import type { ConsoleCommand } from '../context';

export const open: ConsoleCommand = {
  summary: "Open the active launcher URL in the system browser (needs /trust, or the CA trusted another way)",
  usage: 'open [external]',
  async run({ session, openExternal }, args) {
    if (args.length > 1 || (args.length === 1 && args[0] !== 'external')) throw new Error('usage: open [external]');
    if (!session.active) throw new Error('nothing is launched: use "launch <name|path>" first');
    const url = session.active.started.launcher.url;
    await openExternal(url);
    return `opened ${url} in the system browser`;
  },
};
