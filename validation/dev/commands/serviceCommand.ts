// The one builder for the commands that act on a single service of the active launch.
import type { ConsoleCommand } from '../context';
import type { EnvironmentControl } from '../../lib/localLauncher';

export function serviceCommand(name: string, summary: string, act: (environment: EnvironmentControl, id: string) => Promise<void>): ConsoleCommand {
  return {
    summary,
    usage: `${name} <service>`,
    async run({ session }, [id]) {
      if (!id) throw new Error(`usage: ${name} <service>`);
      await act(session.environment, id);
      return `${name} ${id}: done`;
    },
  };
}
