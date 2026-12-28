/**
 * Launcher page plugins: code the HOST (an IDE extension, the Builderforce app) adds to the launcher page, so
 * a launch can show and drive more than the application — a manifest's agents, for one — without this runtime
 * depending on the host's packages.
 *
 * The host hands `createLocalLauncher` each plugin's ES module text (`LauncherPluginSource`) and, optionally, its
 * stylesheet. The launcher serves both from the page's own origin (`/launcher/plugins/<id>.js` and `<id>.css`, so
 * the page's `script-src 'self'` and `style-src 'self'` admit them; nothing inline is) and
 * lists it in `launch.json` with its `config` — which travels only on that token-gated answer. Once the
 * application is booted, the page imports each module and calls its `activate(context)` export.
 *
 * A plugin is the host's own code, trusted like the page itself. What it receives is narrow: the parsed
 * manifest and its resolved state policy, the runtime and application the page booted, the `env.*` tool port
 * for an agent, the launch's model relay, a Shield reporter, and a panel beside the application's preview. A plugin that fails to load or activate is reported as a problem and
 * the launch goes on without it.
 */
import type { AppManifest, StatePolicy } from '@seanhogg/builderforce-webcontainers-core/manifest';
import type { EnvironmentAgent, EnvironmentToolPort } from '../agents/environmentToolPort.js';
import type { HostRelay } from '../app/hostRelay.js';
import type { ApplicationRuntime } from '../app/types.js';
import type { PreviewRuntime } from '../runtimeOptions.js';
import type { ShieldReporter } from '../security/shieldTelemetry.js';
import type { ScheduleTargets } from '../app/manifestScheduler.js';
import type { LauncherReport } from './protocol.js';

/** A plugin id: lowercase letters, digits and `-`, starting with a letter. It names its file and its panels' prefix. */
export const LAUNCHER_PLUGIN_ID = /^[a-z][a-z0-9-]{0,63}$/;

/** Where the page imports a plugin from, on its own origin. */
export const LAUNCHER_PLUGIN_PREFIX = '/launcher/plugins/';

export const launcherPluginPath = (id: string): string => `${LAUNCHER_PLUGIN_PREFIX}${id}.js`;
export const launcherPluginStylePath = (id: string): string => `${LAUNCHER_PLUGIN_PREFIX}${id}.css`;

/** What each file a plugin serves is sent as, by its extension. */
export const LAUNCHER_PLUGIN_FILE_TYPES: Readonly<Record<string, string>> = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

/** What the host gives `createLocalLauncher`. */
export interface LauncherPluginSource {
  id: string;
  /** The plugin's entry module exporting `activate`. */
  module: string;
  /** Optional sibling modules named `<id>-<chunk>.js`. Only the entry module is activated. */
  chunks?: ReadonlyMap<string, () => Promise<string>>;
  /** The plugin's stylesheet text, linked by the page before the module is imported. */
  style?: string;
  /** JSON-serialisable settings the plugin reads (its labels in the editor's language, its options). */
  config?: unknown;
}

/** A plugin as `launch.json` lists it. */
export interface LaunchPluginInfo {
  id: string;
  url: string;
  /** The plugin's stylesheet, when it has one. */
  styleUrl?: string;
  config?: unknown;
}

/** A view a plugin shows beside the application's preview. */
export interface LauncherPanel {
  /** Unique on the page; prefixed with the plugin's id by the host (`<plugin>:<id>`). */
  id: string;
  /** The tab's text, already in the page's language. */
  title: string;
  element: HTMLElement;
}

export interface LauncherPanels {
  /** Add a tab beside the application's preview. With `primary`, the page opens on it instead of the preview. */
  add(panel: LauncherPanel, options?: { primary?: boolean }): void;
  /** Bring a panel (or `app`, the application's preview) to the front. */
  show(id: string): void;
}

/** Which tab is in front, read-only: a plugin reacts to it (an Agents panel refreshing when it is shown). */
export interface LauncherActiveTab {
  /** The tab in front: `app`, one of this plugin's own panel ids as it added it, or another plugin's `<plugin>:<id>`. */
  current(): string;
  /** `listener(id)` is called when the tab in front changes (ids as in `current`); returns the function that stops it. */
  onChange(listener: (id: string) => void): () => void;
}

export interface LauncherPluginContext {
  /**
   * The latest valid manifest: the one the page planned the launch from until a valid edit of the manifest file
   * (see `onManifestChange`), then that edit. A GETTER: read it again rather than keeping the first value. When the
   * manifest is followed (a manifest FILE and plugins) it is read-only and deep-frozen: copy before mutating, and it
   * can already reflect an edit made before activation. Otherwise (a manifest given as text, the override source) it
   * is the launch's own object, as before. A plugin that never calls `onManifestChange` and reads it once sees what
   * it always did. It is never replaced by an invalid manifest.
   */
  readonly manifest: AppManifest;
  /**
   * `listener(next)` is called with the new manifest when the manifest file is edited into a valid manifest that
   * differs from the current one (after a short quiet period; bursts of saves are one call, an identical rewrite
   * is none). An invalid edit is reported to the launch's diagnostics and never delivered. Returns the function
   * that stops it; every subscription also ends when `signal` aborts. Services are NOT restarted by a change:
   * the plugin applies what it reads (an agent's budget, for one). Does nothing for a manifest given as text.
   */
  onManifestChange(listener: (next: AppManifest) => void): () => void;
  /** The environment the launch runs. */
  environment: string;
  /** How the environment's state persists (`capabilities.state`, resolved): a plugin keeps its own state by it. */
  state: Required<StatePolicy>;
  /** Whether the application has a page to preview: a plugin choosing to be the primary view reads this. */
  hasPreview: boolean;
  runtime: PreviewRuntime;
  application: ApplicationRuntime;
  /**
   * The `env.*` tool port for one agent (`agents/environmentToolPort.ts`): the one way an agent touches the
   * environment, checked against its allowlist and reported to the Shield. Built by the page, so a plugin never
   * reaches the file system or a process directly.
   */
  environmentPort(agent: EnvironmentAgent): EnvironmentToolPort;
  /** The launch's model relay (`/__bf/ai`); absent when the host supplies none. */
  hostRelay?: HostRelay;
  /** Where a plugin's refusals and policy events go: the page's Shield. */
  shield: ShieldReporter;
  /** This plugin's `config`, as the host gave it. */
  config: unknown;
  panels: LauncherPanels;
  /** The tab in front, and when it changes. */
  activeTab: LauncherActiveTab;
  /** A line in the launch's diagnostics (the host's `onReport`/`onLog`). */
  report(entry: LauncherReport): void;
  /**
   * The launch's scheduler (`createManifestScheduler`): the page fires the manifest's `jobs` and its agents'
   * `triggers.cron` while it holds the application's schedule lock. A plugin that runs the agents binds what an agent
   * fire does (`schedule.bind({ agent: workforce.fireAgentTrigger })`); until one does, agent fires are skipped.
   * Returns the function that unbinds.
   */
  schedule: { bind(targets: Pick<ScheduleTargets, 'agent'>): () => void };
  /** Aborted when the page goes away: stop timers, cancel runs, flush checkpoints. */
  signal: AbortSignal;
}

export interface LauncherPluginModule {
  activate(context: LauncherPluginContext): void | Promise<void>;
}

/** Each source's issues, or none: a bad id, a duplicate id, or a module that is not text. Thrown by `createLocalLauncher`. */
export function launcherPluginIssues(plugins: readonly LauncherPluginSource[]): string[] {
  const seen = new Set<string>();
  const files = new Set(plugins.map((plugin) => `${plugin?.id}.js`));
  return plugins.flatMap((plugin, index): string[] => {
    const at = `plugins[${index}]`;
    if (typeof plugin?.id !== 'string' || !LAUNCHER_PLUGIN_ID.test(plugin.id)) return [`${at}: an id is lowercase letters, digits and "-", starting with a letter.`];
    if (seen.has(plugin.id)) return [`${at}: plugin "${plugin.id}" is given twice.`];
    seen.add(plugin.id);
    for (const [name, load] of plugin.chunks ?? []) {
      if (typeof name !== 'string' || !name.startsWith(plugin.id + '-') || !/^[a-zA-Z0-9_-]+\.js$/.test(name) || files.has(name) || typeof load !== 'function') {
        return [`${at}: invalid or duplicate launcher module name or loader.`];
      }
      files.add(name);
    }
    if (typeof plugin.module !== 'string' || plugin.module.trim() === '') return [`${at}: plugin "${plugin.id}" has no module text.`];
    if (plugin.style !== undefined && typeof plugin.style !== 'string') return [`${at}: plugin "${plugin.id}" has a style that is not text.`];
    try {
      JSON.stringify(plugin.config ?? null);
    } catch {
      return [`${at}: plugin "${plugin.id}" has a config that is not JSON.`];
    }
    return [];
  });
}
