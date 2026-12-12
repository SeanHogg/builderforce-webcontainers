import type { ConsoleCommand } from '../context';

export const TRUST_HINT = "This URL needs the local CA trusted: run /trust (the console's own browser works either way).";

export const launch: ConsoleCommand = {
  summary: 'Start a scenario (or folder) and open it in the browser; closes the current one',
  usage: 'launch <name|path> [environment]',
  async run({ session, caTrust }, [target, environment]) {
    if (!target) throw new Error('usage: launch <name|path> [environment]');
    const url = await session.launch(session.resolve(target, environment));
    const lines = [`launched ${session.active!.scenario.name}: ${url}`];
    if (session.ca === 'persistent') {
      try {
        if ((await caTrust.status()).trusted !== true) lines.push(TRUST_HINT);
      } catch (error) {
        lines.push(`(could not check whether the local CA is trusted: ${error instanceof Error ? error.message : String(error)})`);
      }
    }
    return lines.join('\n');
  },
};
