import { serviceCommand } from './serviceCommand';

export const start = serviceCommand('start', 'Start a stopped service', (environment, id) => environment.startService(id));
