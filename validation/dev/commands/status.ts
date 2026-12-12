import type { ConsoleCommand } from '../context';
import { formatTable } from '../format';

export const status: ConsoleCommand = {
  summary: 'Service states of the active launch',
  usage: 'status',
  async run({ session }) {
    const view = session.environment.view();
    if (!view) return 'no frame from the page yet';
    return formatTable(['service', 'state', 'port', 'url', 'restarts'], view.services.map((s) => [s.id, s.state, s.port === undefined ? '' : String(s.port), s.url ?? '', String(s.restarts ?? 0)]));
  },
};
