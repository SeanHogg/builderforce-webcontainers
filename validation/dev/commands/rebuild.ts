import type { ConsoleCommand } from '../context';

export const rebuild: ConsoleCommand = {
  summary: 'Rebuild the local dist (--page-only: only the host page), reload the launcher module, relaunch the active scenario',
  usage: 'rebuild [--page-only]',
  async run({ build, session }, args) {
    const unknown = args.filter((a) => a !== '--page-only');
    if (unknown.length > 0) throw new Error('usage: rebuild [--page-only]');
    const code = await build(args);
    if (code !== 0) throw new Error(`the build failed (exit ${code}); the running launcher is unchanged`);
    const url = await session.relaunch();
    return url ? `rebuilt and relaunched ${session.active!.scenario.name}: ${url}` : 'rebuilt (nothing was launched)';
  },
};
