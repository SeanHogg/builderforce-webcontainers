// @vitest-environment jsdom
/**
 * Host page plugins (`src/launcher/plugin.ts`): the source contract, the module route on the page origin, the
 * plugin host (each plugin isolated, panels scoped by id), and the panel tabs beside the application's preview.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LAUNCHER_LABELS } from '../../src/launcher/labels.js';
import { launcherPluginIssues, launcherPluginPath, launcherPluginStylePath, type LauncherPluginContext } from '../../src/launcher/plugin.js';
import { activatePlugins, type SharedPluginContext } from '../../src/launcher/page/pluginHost.js';
import { createLauncherView } from '../../src/launcher/page/view/launcherView.js';
import { APP_PANEL_ID, createPanelTabs } from '../../src/launcher/page/view/panelTabs.js';
import { buildLaunchInfo } from '../../src/launcher/server/launchInfo.js';
import { servePageOrigin, type PageRouteContext } from '../../src/launcher/server/pageRoutes.js';

afterEach(() => document.body.replaceChildren());

describe('launcher plugin sources', () => {
  it('accepts well-formed sources', () => {
    expect(launcherPluginIssues([{ id: 'agents', module: 'export function activate() {}', config: { labels: { tab: 'Agents' } } }])).toEqual([]);
  });

  it('refuses a bad id, a duplicate, an empty module, a config that is not JSON and a style that is not text', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(
      launcherPluginIssues([
        { id: 'Agents', module: 'x' },
        { id: 'a', module: 'x' },
        { id: 'a', module: 'y' },
        { id: 'b', module: '  ' },
        { id: 'c', module: 'x', config: cyclic },
        { id: 'd', module: 'x', style: 42 as unknown as string },
      ]),
    ).toEqual([
      expect.stringContaining('plugins[0]'),
      expect.stringContaining('given twice'),
      expect.stringContaining('no module text'),
      expect.stringContaining('not JSON'),
      expect.stringContaining('style that is not text'),
    ]);
  });

  it('requires chunk names local to the plugin and reserves every entry filename', () => {
    const plugin = (name: string) => ({ id: 'agents', module: 'export {}', chunks: new Map([[name, async () => 'export {}']]) });
    expect(launcherPluginIssues([plugin('agents-ABCD.js')])).toEqual([]);
    for (const name of ['agents-../x.js', 'other-A.js', 'agents-A.js.map']) {
      expect(launcherPluginIssues([plugin(name)])).toHaveLength(1);
    }
    expect(launcherPluginIssues([plugin('agents-extra.js'), { id: 'agents-extra', module: 'export {}' }])).toHaveLength(1);
  });

  it('serves a plugin and its stylesheet under /launcher/plugins/, and nothing it was not given', async () => {
    let loads = 0;
    const plugins = new Map<string, string | (() => Promise<string>)>([
      ['agents.js', 'export const activate = () => {};'],
      ['agents.css', '.bfw { color: red; }'],
      ['agents-ABCD.js', async () => { loads++; return 'export const lazy = true;'; }],
    ]);
    const ask = async (path: string) => {
      const answer = { status: 0, headers: {} as Record<string, string>, body: undefined as unknown };
      const req = { method: 'GET', headers: {}, url: path } as unknown as IncomingMessage;
      const res = {
        writeHead(status: number, headers: Record<string, string>) {
          answer.status = status;
          answer.headers = headers;
        },
        end(body?: unknown) {
          answer.body = body;
        },
      } as unknown as ServerResponse;
      const hosts = { appOriginTemplate: 'http://{key}.localhost:1', relayOrigin: 'http://127.0.0.1:2' };
      await servePageOrigin(req, res, new URL(path, 'http://localhost:3'), { hosts, assets: { page: {}, scripts: {} }, plugins } as unknown as PageRouteContext);
      return answer;
    };
    const served = await ask(launcherPluginPath('agents'));
    expect(served.status).toBe(200);
    expect(served.headers['Content-Type']).toBe('text/javascript; charset=utf-8');
    expect(String(served.body)).toBe('export const activate = () => {};');
    const style = await ask(launcherPluginStylePath('agents'));
    expect(style.status).toBe(200);
    expect(style.headers['Content-Type']).toBe('text/css; charset=utf-8');
    expect(String(style.body)).toBe('.bfw { color: red; }');
    expect((await ask('/launcher/plugins/other.js')).status).toBe(404);
    expect(loads).toBe(0);
    const chunk = await ask('/launcher/plugins/agents-ABCD.js');
    expect(chunk.status).toBe(200);
    expect(String(chunk.body)).toBe('export const lazy = true;');
    expect(loads).toBe(1);
    expect((await ask('/launcher/plugins/other.css')).status).toBe(404);
    expect((await ask('/launcher/plugins/agents.json')).status).toBe(404);
    expect((await ask('/launcher/plugins/agents')).status).toBe(404);
  });

  it('lists plugins in launch.json with their config, and omits the key when there are none', async () => {
    const base = {
      root: process.cwd(),
      projectId: 'p1',
      hosts: { relayOrigin: 'https://127.0.0.1:1', appOriginTemplate: 'https://{key}.localhost:1', pageOrigin: 'https://localhost:1' } as never,
      manifestText: '{"version":1}',
      dotnet: { dir: null, reason: 'none' } as never,
      aiRelay: false,
    };
    const info = await buildLaunchInfo({ ...base, plugins: [{ id: 'agents', url: launcherPluginPath('agents'), styleUrl: launcherPluginStylePath('agents'), config: { mode: 'x' } }] });
    expect(info.plugins).toEqual([{ id: 'agents', url: '/launcher/plugins/agents.js', styleUrl: '/launcher/plugins/agents.css', config: { mode: 'x' } }]);
    expect(await buildLaunchInfo({ ...base, plugins: [] })).not.toHaveProperty('plugins');
  });
});

describe('panel tabs', () => {
  const app = () => ({ title: 'App', element: document.createElement('div') });

  it('hides the strip while the application is the only panel', () => {
    const tabs = createPanelTabs(app());
    expect(tabs.root.querySelector('[role="tablist"]')!.hasAttribute('hidden')).toBe(true);
    expect(tabs.current()).toBe(APP_PANEL_ID);
  });

  it('shows the strip with a second panel, and a primary panel opens first', () => {
    const tabs = createPanelTabs(app());
    const world = document.createElement('div');
    tabs.add({ id: 'agents:world', title: 'Agents', element: world }, { primary: true });
    const strip = tabs.root.querySelector('[role="tablist"]')!;
    expect(strip.hasAttribute('hidden')).toBe(false);
    expect(tabs.current()).toBe('agents:world');
    const [appTab, worldTab] = [...strip.querySelectorAll('[role="tab"]')];
    expect(worldTab!.getAttribute('aria-selected')).toBe('true');
    expect(appTab!.getAttribute('aria-selected')).toBe('false');
    expect(world.closest('[role="tabpanel"]')!.hasAttribute('hidden')).toBe(false);
  });

  it('a non-primary panel does not take the front, and a tab the person picked is kept', () => {
    const tabs = createPanelTabs(app());
    tabs.add({ id: 'a:one', title: 'One', element: document.createElement('div') });
    expect(tabs.current()).toBe(APP_PANEL_ID);
    (tabs.root.querySelectorAll('[role="tab"]')[1] as HTMLButtonElement).click();
    tabs.add({ id: 'b:two', title: 'Two', element: document.createElement('div') }, { primary: true });
    expect(tabs.current()).toBe('a:one');
  });

  it('moves between tabs with the arrow keys', () => {
    const tabs = createPanelTabs(app());
    tabs.add({ id: 'a:one', title: 'One', element: document.createElement('div') });
    document.body.append(tabs.root);
    const first = tabs.root.querySelector<HTMLElement>('[role="tab"]')!;
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(tabs.current()).toBe('a:one');
    expect(document.activeElement?.textContent).toBe('One');
  });

  it('refuses a panel id shown twice', () => {
    const tabs = createPanelTabs(app());
    expect(() => tabs.add({ id: APP_PANEL_ID, title: 'x', element: document.createElement('div') })).toThrow(/already shown/);
  });

  it('the launcher view keeps the preview and logs in the application panel', () => {
    const view = createLauncherView(document.body, DEFAULT_LAUNCHER_LABELS, { restart: () => undefined, showLogs: () => undefined });
    const appPanel = document.querySelector('.bf-panel-app')!;
    expect(appPanel.contains(view.preview.root)).toBe(true);
    expect(appPanel.contains(view.logs.root)).toBe(true);
    expect(document.querySelector('[role="tab"]')!.textContent).toBe(DEFAULT_LAUNCHER_LABELS.appPanel);
  });
});

describe('the plugin host', () => {
  const shared = { manifest: { version: 1 }, environment: 'local', hasPreview: false, signal: new AbortController().signal } as unknown as SharedPluginContext;

  it('activates each plugin with its own config and panels scoped under its id', async () => {
    const tabs = createPanelTabs({ title: 'App', element: document.createElement('div') });
    const seen: LauncherPluginContext[] = [];
    const modules: Record<string, unknown> = {
      '/launcher/plugins/agents.js': {
        activate(context: LauncherPluginContext) {
          seen.push(context);
          context.panels.add({ id: 'world', title: 'Agents', element: document.createElement('div') }, { primary: !context.hasPreview });
        },
      },
    };
    const onFailure = vi.fn();
    const order: string[] = [];
    await activatePlugins([{ id: 'agents', url: '/launcher/plugins/agents.js', styleUrl: '/launcher/plugins/agents.css', config: { tab: 'Agents' } }], shared, tabs, {
      importModule: async (url) => (order.push(url), modules[url]),
      linkStylesheet: (url) => void order.push(url),
      onFailure,
    });
    expect(onFailure).not.toHaveBeenCalled();
    // The stylesheet is linked before the module runs, so the first paint is styled.
    expect(order).toEqual(['/launcher/plugins/agents.css', '/launcher/plugins/agents.js']);
    expect(seen[0]!.config).toEqual({ tab: 'Agents' });
    expect(seen[0]!.manifest).toBe(shared.manifest);
    expect(tabs.current()).toBe('agents:world');
    seen[0]!.panels.show('app');
    expect(tabs.current()).toBe(APP_PANEL_ID);
  });

  it('reports a plugin that fails to load, has no activate, or throws, and still starts the others', async () => {
    const tabs = createPanelTabs({ title: 'App', element: document.createElement('div') });
    const started = vi.fn();
    const modules: Record<string, () => Promise<unknown>> = {
      '/p/missing.js': async () => {
        throw new Error('404');
      },
      '/p/empty.js': async () => ({}),
      '/p/throws.js': async () => ({
        activate() {
          throw new Error('boom');
        },
      }),
      '/p/good.js': async () => ({ activate: started }),
    };
    const onFailure = vi.fn();
    await activatePlugins(
      ['missing', 'empty', 'throws', 'good'].map((id) => ({ id, url: `/p/${id}.js` })),
      shared,
      tabs,
      { importModule: (url) => modules[url]!(), onFailure },
    );
    expect(onFailure.mock.calls).toEqual([
      ['missing', '404'],
      ['empty', 'The module has no activate() export.'],
      ['throws', 'boom'],
    ]);
    expect(started).toHaveBeenCalledTimes(1);
  });
});
