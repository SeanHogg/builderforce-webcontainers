// Whether the persistent launcher CA is trusted by this machine, and how to trust it. All CA and trust knowledge lives in the
// launcher (`loadOrCreateLocalCa`, `caTrustCommand`, `caTrustCheckCommand`); this only asks it and runs what it describes.
import { spawn } from 'node:child_process';
import { loadLauncherModule, type LauncherModule, type TrustCommand, type TrustPlan } from './localLauncher';

export interface TrustStatus {
  /** `true`/`false` where the platform can be asked cheaply; `null` where it cannot (Linux). */
  trusted: boolean | null;
  /** The command to run (or the instructions to follow) to trust the CA. */
  plan: TrustPlan;
}

/** What the console's `trust` command and the post-`launch` hint need; injectable in tests. */
export interface CaTrust {
  status(): Promise<TrustStatus>;
  run(command: TrustCommand): Promise<number>;
}

/** Runs a command without a shell (the launcher names the tool by absolute path); resolves with its exit code. */
function runCommand(command: TrustCommand, stdio: 'inherit' | 'ignore'): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(command.command, command.args, { cwd: command.cwd, stdio, shell: false });
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
}

export function createCaTrust(deps: { load?: () => Promise<LauncherModule>; exec?: typeof runCommand } = {}): CaTrust {
  const load = deps.load ?? (() => loadLauncherModule());
  const exec = deps.exec ?? runCommand;
  return {
    async status() {
      const launcher = await load();
      const ca = await launcher.loadOrCreateLocalCa(launcher.defaultCaStoreDir());
      const check = launcher.caTrustCheckCommand(ca);
      return {
        trusted: check ? (await exec(check, 'ignore')) === 0 : null,
        plan: launcher.caTrustCommand(ca),
      };
    },
    run: (command) => exec(command, 'inherit'),
  };
}
