// Command line of `pnpm dev`: `[--no-build] [--throwaway-ca] [--scenarios <dir>]... [command words...]`. A command given on the line runs once and exits.

export interface DevArgs {
  noBuild: boolean;
  scenarioFlags: string[];
  /** `--throwaway-ca`: launch with a temp CA (only the console's own browser trusts it) instead of the user's persistent one. */
  throwawayCa?: true;
  /** The one-shot command line (e.g. `['check', 'all']`); empty for the interactive console. */
  command: string[];
}

/** The parsed args, or a string describing what is wrong. */
export function parseDevArgs(argv: readonly string[]): DevArgs | string {
  const out: DevArgs = { noBuild: false, scenarioFlags: [], command: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--no-build') out.noBuild = true;
    else if (arg === '--throwaway-ca') out.throwawayCa = true; // only present when given
    else if (arg === '--scenarios') {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) return '--scenarios needs a folder.';
      out.scenarioFlags.push(value);
    } else if (arg.startsWith('--scenarios=')) out.scenarioFlags.push(arg.slice('--scenarios='.length));
    else out.command.push(arg);
  }
  return out;
}
