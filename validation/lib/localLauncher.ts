// Starts the BUILT local launcher (`createLocalLauncher` from packages/browser/dist) on a project folder. The one owner of that
// logic: the 11-launcher spec, the scenario runner and the dev console all start launchers here.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DIST } from './paths.mjs';

/** The slice of the launcher's environment control the harness uses (see packages/browser/src/launcher/environmentProtocol.ts). */
export interface EnvironmentControl {
  view(): EnvironmentViewLike | null;
  logs?(): readonly LogLine[];
  onChange(listener: () => void): () => void;
  restart(id: string): Promise<void>;
  stopService(id: string): Promise<void>;
  startService(id: string): Promise<void>;
  stopAll(): Promise<void>;
}

interface LogLine {
  serviceId: string;
  source: 'output' | 'runtime';
  text: string;
  at?: number;
}

/** The slice of core's `EnvironmentView` the harness reads (structural: validation/ does not import runtime source). */
export interface EnvironmentViewLike {
  services: Array<{
    id: string;
    state: string;
    finished?: boolean;
    port?: number;
    url?: string;
    exitCode?: number;
    restarts?: number;
    lastError?: { phase: string; message: string; willRestart?: boolean };
  }>;
}

export interface Launcher {
  url: string;
  port: number;
  close(): Promise<void>;
  environment: EnvironmentControl;
}

/** A command the launcher's trust helpers describe (structural: validation/ does not import runtime source). */
export interface TrustCommand {
  command: string;
  args: string[];
  cwd: string;
  display: string;
}

export type TrustPlan = { kind: 'command'; trust: TrustCommand } | { kind: 'manual'; instructions: string };

/** The local CA the launcher signs its certificate with (the fields the trust helpers read). */
export interface LocalCaLike {
  certPem: string;
  certPath: string;
  derPath: string;
}

export type LauncherModule = {
  createLocalLauncher(options: Record<string, unknown>): Promise<Launcher>;
  defaultCaStoreDir(): string;
  loadOrCreateLocalCa(storeDir: string): Promise<LocalCaLike>;
  caTrustCommand(ca: LocalCaLike): TrustPlan;
  caTrustCheckCommand(ca: LocalCaLike): TrustCommand | null;
};

/**
 * The built launcher module, imported by file URL. `generation` adds a `?bfwc-g=` query that
 * `dev/cacheBustHooks.mjs` carries down the whole import graph, so a rebuilt dist loads fresh code.
 */
export function loadLauncherModule(generation?: number): Promise<LauncherModule> {
  const url = pathToFileURL(join(DIST, 'launcher/server/index.js')).href;
  return import(generation ? `${url}?bfwc-g=${generation}` : url) as Promise<LauncherModule>;
}

type StartOptions = {
  /** An existing folder: used in place, never copied and never deleted. */
  projectDir?: string;
  /** Files to write into a fresh temp folder, deleted on close. */
  files?: Record<string, string>;
  environment?: string;
  manifestText?: string;
  /** Which launcher module to start (default: the built one, loaded once). */
  generation?: number;
  /**
   * Which CA signs the launcher's certificate. `throwaway` (default): a temp store, deleted on close; only a browser started with
   * the CA-ignore args gets through. `persistent`: the user's own `defaultCaStoreDir()` CA (the one the VSIX and `bfwc-launch`
   * use), which a normal browser can be told to trust; it is never deleted.
   */
  ca?: 'persistent' | 'throwaway';
  /** Any other `createLocalLauncher` option; it wins over the harness defaults (including `tls`). */
  [extra: string]: unknown;
};

export interface StartedLauncher {
  launcher: Launcher;
  dir: string;
  token: string;
  origin: string;
  reports: any[];
  logs: string[];
  errors: unknown[];
  close(): Promise<void>;
}

/** `deps.loadModule` is injectable so a test can start a fake launcher; the default is the built one. */
export async function startLocalLauncher(options: StartOptions, deps: { loadModule?: typeof loadLauncherModule } = {}): Promise<StartedLauncher> {
  const loadModule = deps.loadModule ?? loadLauncherModule;
  const { projectDir, files, generation, environment, manifestText, ca = 'throwaway', ...extra } = options;
  if ((projectDir === undefined) === (files === undefined)) throw new Error('startLocalLauncher needs exactly one of projectDir or files.');
  const { createLocalLauncher, defaultCaStoreDir } = await loadModule(generation);
  const tempDirs: string[] = [];
  const makeTemp = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };
  let dir = projectDir ?? '';
  if (files !== undefined) {
    dir = makeTemp('bfwc-validate-proj-');
    for (const [path, contents] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), contents);
    }
  }
  const reports: any[] = [];
  const logs: string[] = [];
  const errors: unknown[] = [];
  const removeTemps = () => {
    for (const temp of tempDirs.splice(0)) rmSync(temp, { recursive: true, force: true });
  };
  let launcher: Launcher;
  try {
    launcher = await createLocalLauncher({
      projectDir: dir,
      // Only a temp store is tracked in tempDirs, so close() can never delete the persistent one.
      tls: { storeDir: ca === 'persistent' ? defaultCaStoreDir() : makeTemp('bfwc-validate-lca-') },
      onReport: (r: unknown) => reports.push(r),
      onLog: (l: string) => logs.push(l),
      onError: (e: unknown) => errors.push(e),
      ...(environment !== undefined ? { environment } : {}),
      ...(manifestText !== undefined ? { manifestText } : {}),
      ...extra,
    });
  } catch (error) {
    removeTemps();
    throw error;
  }
  const url = new URL(launcher.url);
  return {
    launcher,
    dir,
    token: new URLSearchParams(url.hash.slice(1)).get('token')!,
    origin: url.origin,
    reports,
    logs,
    errors,
    async close() {
      try {
        await launcher.close();
      } finally {
        removeTemps();
      }
    },
  };
}
