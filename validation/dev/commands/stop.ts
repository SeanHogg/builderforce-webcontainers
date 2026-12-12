import { serviceCommand } from './serviceCommand';

export const stop = serviceCommand('stop', 'Stop a service', (environment, id) => environment.stopService(id));
