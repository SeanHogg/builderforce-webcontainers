/**
 * Activates the host's page plugins (`../plugin.ts`) once the application is booted: each stylesheet is linked and
 * each module imported from the page's own origin, and its `activate(context)` called with a context of its own (its `config`, its
 * panels under its id). Plugins start independently: one that fails to load, has no `activate`, or throws is
 * reported through `onFailure` and the others — and the launch — go on.
 */
import type { LaunchPluginInfo, LauncherPluginContext, LauncherPluginModule } from '../plugin.js';
import { messageOf } from '../../app/asyncHelpers.js';
import type { ManifestWatch } from './manifestWatch.js';
import { APP_PANEL_ID, type PanelTabs } from './view/panelTabs.js';

/** What every plugin shares: all of its context but its `config`, `panels`, `activeTab` and `onManifestChange` (each is built per plugin). */
export type SharedPluginContext = Omit<LauncherPluginContext, 'config' | 'panels' | 'activeTab' | 'onManifestChange'>;

export interface PluginHostDeps {
  /**
   * The manifest's change feed (`manifestWatch.ts`); without it `manifest` is fixed and `onManifestChange` never fires.
   * `manifestFollow.ts` supplies it only for a launch with plugins and a manifest file.
   */
  manifests?: Pick<ManifestWatch, 'current' | 'subscribe'>;
  /** Default: a dynamic `import()` of the plugin's URL. */
  importModule?(url: string): Promise<unknown>;
  /** Default: a `<link rel="stylesheet">` in the document's head. */
  linkStylesheet?(url: string): void;
  onFailure(pluginId: string, message: string): void;
}

const isPluginModule = (value: unknown): value is LauncherPluginModule =>
  !!value && typeof value === 'object' && typeof (value as { activate?: unknown }).activate === 'function';

/** The page's panels as one plugin sees them: its panel ids live under `<plugin>:`, and `app` is the application. */
function panelsFor(pluginId: string, panels: PanelTabs): LauncherPluginContext['panels'] {
  const scoped = (id: string) => (id === APP_PANEL_ID ? id : `${pluginId}:${id}`);
  return {
    add: (panel, options) => panels.add({ ...panel, id: scoped(panel.id) }, options),
    show: (id) => panels.show(scoped(id)),
  };
}

/** The active tab as one plugin sees it: its own panels under the ids it added them with (`panelsFor`'s inverse). */
export function activeTabFor(pluginId: string, panels: Pick<PanelTabs, 'current' | 'onChange'>): LauncherPluginContext['activeTab'] {
  const prefix = `${pluginId}:`;
  const visible = (id: string) => (id.startsWith(prefix) ? id.slice(prefix.length) : id);
  return {
    current: () => visible(panels.current()),
    onChange: (listener) => panels.onChange((id) => listener(visible(id)), pluginId),
  };
}

/**
 * One plugin's full context. `manifest` is a getter over the manifest feed (a spread would freeze it), and the
 * plugin's manifest subscriptions end when the page's `signal` aborts (the launcher's shutdown).
 */
export function contextFor(plugin: LaunchPluginInfo, shared: SharedPluginContext, panels: PanelTabs, deps: Pick<PluginHostDeps, 'manifests'>): LauncherPluginContext {
  const subscriptions = new Set<() => void>();
  const stopAll = () => {
    for (const stop of [...subscriptions]) stop();
    subscriptions.clear();
  };
  shared.signal?.addEventListener('abort', stopAll, { once: true });
  const context = {
    ...shared,
    config: plugin.config,
    panels: panelsFor(plugin.id, panels),
    activeTab: activeTabFor(plugin.id, panels),
    onManifestChange(listener: (next: LauncherPluginContext['manifest']) => void) {
      if (!deps.manifests || shared.signal?.aborted) return () => undefined;
      // A fresh closure per call: the same listener subscribed twice is two subscriptions, each stopped on its own.
      const unsubscribe = deps.manifests.subscribe((next) => listener(next));
      const stop = () => {
        unsubscribe();
        subscriptions.delete(stop);
      };
      subscriptions.add(stop);
      return stop;
    },
  };
  if (deps.manifests) Object.defineProperty(context, 'manifest', { get: () => deps.manifests!.current(), enumerable: true, configurable: true });
  return context as LauncherPluginContext;
}

/** Activate every plugin; resolves once each has started or failed. */
export async function activatePlugins(plugins: readonly LaunchPluginInfo[], shared: SharedPluginContext, panels: PanelTabs, deps: PluginHostDeps): Promise<void> {
  const importModule = deps.importModule ?? ((url: string) => import(/* @vite-ignore */ url));
  const linkStylesheet = deps.linkStylesheet ?? ((url: string) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = url;
    document.head.append(link);
  });
  await Promise.all(
    plugins.map(async (plugin) => {
      try {
        if (plugin.styleUrl) linkStylesheet(plugin.styleUrl);
        const module = await importModule(plugin.url);
        if (!isPluginModule(module)) throw new TypeError('The module has no activate() export.');
        await module.activate(contextFor(plugin, shared, panels, deps));
      } catch (error) {
        deps.onFailure(plugin.id, messageOf(error));
      }
    }),
  );
}
