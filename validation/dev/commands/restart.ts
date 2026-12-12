import { serviceCommand } from './serviceCommand';

export const restart = serviceCommand('restart', 'Restart a service', (environment, id) => environment.restart(id));
