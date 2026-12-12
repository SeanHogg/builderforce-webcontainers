import type { ConsoleCommand } from '../context';
import { formatTable } from '../format';

export const list: ConsoleCommand = {
  summary: 'Discovered scenarios',
  usage: 'list',
  async run({ session }) {
    if (session.scenarios.length === 0) return 'No scenarios. Pass --scenarios <dir> or set BFWC_SCENARIOS; "launch <path>" still works on any folder.';
    return formatTable(['name', 'dir', 'environment'], session.scenarios.map((s) => [s.name, s.dir, s.environment ?? '(default)']));
  },
};
