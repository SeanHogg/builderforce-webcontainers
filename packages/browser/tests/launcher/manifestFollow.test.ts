// @vitest-environment jsdom
/**
 * The page's manifest-change wiring (`manifestFollow.ts`): the tap on the change stream feeds the watch, the re-read
 * after the stream opens is fed (and dropped when stale), `pagehide` disposes, and a launch without plugins or with a
 * manifest given as text follows nothing. Also the startup parity of .NET declines and the plugin host's subscriptions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LAUNCHER_LABELS } from '../../src/launcher/labels.js';
import type { LauncherPluginContext } from '../../src/launcher/plugin.js';
import type { LauncherReport, LaunchInfo, ProjectChange } from '../../src/launcher/protocol.js';
import { planLaunch } from '../../src/launcher/page/launchPlan.js';
import { followManifest } from '../../src/launcher/page/manifestFollow.js';
import { MANIFEST_DEBOUNCE_MS } from '../../src/launcher/page/manifestWatch.js';
import { activatePlugins, type SharedPluginContext } from '../../src/launcher/page/pluginHost.js';
import { usableManifest } from '../../src/launcher/page/usableManifest.js';
import { createPanelTabs } from '../../src/launcher/page/view/panelTabs.js';
import { isProjectAncestor, sameProjectPath } from '../../src/shared/projectPath.js';

const REL = '.builderforce/builderforce.json';
const PROJECT = 'p0123456789abcdef01234567';
const web = { runtime: 'node', command: 'npm run dev', port: 5173, role: 'frontend' };
const base = { version: 1, services: { web } };
const nameOf = (name: string) => ({ ...base, name });
const named = (name: string) => JSON.stringify(nameOf(name));
const edit = (content: string): ProjectChange => ({ path: REL, content });

const infoWith = (overrides: Partial<LaunchInfo> = {}): LaunchInfo =>
  ({
    projectId: PROJECT, projectDir: '/p', environment: null, manifestText: named('one'), manifestPath: '/p/.builderforce/builderforce.json', manifestRel: REL, manifestSource: 'file',
    relayUrl: 'https://r/', previewOriginTemplate: 'https://{key}.x/', dotnet: { bundleUrl: null, reason: 'not installed' }, plugins: [{ id: 'workforce', url: '/p/w.js' }], ...overrides,
  }) as unknown as LaunchInfo;

function follow(info: LaunchInfo, launch: () => Promise<LaunchInfo> = async () => info) {
  const reports: LauncherReport[] = [];
  let pagehide: (() => void) | undefined;
  const page = { addEventListener: vi.fn((_type: 'pagehide', listener: () => void) => void (pagehide = listener)) };
  const followed = followManifest(info, nameOf('one') as never, { client: { launch }, report: (entry) => void reports.push(entry), page, environment: 'local' });
  return { followed, reports, page, pagehide: () => pagehide?.() };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('followManifest', () => {
  it('the observed hook feeds the watch, which delivers after the debounce', () => {
    const { followed } = follow(infoWith());
    const listener = vi.fn();
    followed!.watch.subscribe(listener);
    followed!.observed(edit(named('two')));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).toHaveBeenCalledWith(nameOf('two'));
  });

  it('the re-read after the stream opens is fed to the watch', async () => {
    const { followed } = follow(infoWith(), async () => infoWith({ manifestText: named('edited-early') }));
    const listener = vi.fn();
    followed!.watch.subscribe(listener);
    await followed!.reread();
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).toHaveBeenCalledWith(nameOf('edited-early'));
  });

  it('regression: a re-read that finishes after a streamed change is stale and is dropped', async () => {
    let answer!: (info: LaunchInfo) => void;
    const { followed, reports } = follow(infoWith(), () => new Promise<LaunchInfo>((resolve) => (answer = resolve)));
    const listener = vi.fn();
    followed!.watch.subscribe(listener);
    const reading = followed!.reread();
    followed!.observed(edit(named('streamed')));
    answer(infoWith({ manifestText: named('older') }));
    await reading;
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(nameOf('streamed'));
    expect(reports).toEqual([]);
  });

  it('regression: a re-read that names another manifest path is reported and not fed under the old path', async () => {
    const { followed, reports } = follow(infoWith(), async () => infoWith({ manifestRel: 'builderforce.json', manifestText: named('elsewhere') }));
    const listener = vi.fn();
    followed!.watch.subscribe(listener);
    await followed!.reread();
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    expect(reports).toEqual([expect.objectContaining({ kind: 'diagnostics', subject: 'manifest', text: expect.stringContaining('builderforce.json') })]);
  });

  it('regression: a re-read with no manifest text is reported as a removal, as a deletion is', async () => {
    const { followed, reports } = follow(infoWith(), async () => infoWith({ manifestText: null }));
    const listener = vi.fn();
    followed!.watch.subscribe(listener);
    await followed!.reread();
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    expect(reports[0]!.text).toContain('removed');
  });

  it('a failed re-read is reported', async () => {
    const { followed, reports } = follow(infoWith(), async () => {
      throw new Error('offline');
    });
    await followed!.reread();
    expect(reports[0]!.text).toContain('offline');
  });

  it('pagehide disposes the watch', () => {
    const { followed, pagehide } = follow(infoWith());
    const listener = vi.fn();
    followed!.watch.subscribe(listener);
    followed!.observed(edit(named('two')));
    pagehide();
    expect(vi.getTimerCount()).toBe(0);
    followed!.observed(edit(named('three')));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
  });

  it('regression: no plugins, or a manifest given as text, creates no watch and registers nothing', () => {
    for (const overrides of [{ plugins: undefined }, { plugins: [] }, { manifestSource: 'override' as const }]) {
      const { followed, page } = follow(infoWith(overrides));
      expect(followed).toBeUndefined();
      expect(page.addEventListener).not.toHaveBeenCalled();
    }
  });
});

describe('the plugin host with and without a feed', () => {
  const tabs = () => createPanelTabs({ title: 'App', element: document.createElement('div') });
  const shared = { manifest: nameOf('one'), environment: 'local', hasPreview: false, signal: new AbortController().signal } as unknown as SharedPluginContext;

  async function activate(manifests?: NonNullable<ReturnType<typeof follow>['followed']>['watch']) {
    let context!: LauncherPluginContext;
    await activatePlugins([{ id: 'workforce', url: '/p/w.js' }], shared, tabs(), {
      importModule: async () => ({ activate: (given: LauncherPluginContext) => void (context = given) }),
      onFailure: vi.fn(),
      ...(manifests ? { manifests } : {}),
    });
    return context;
  }

  it('regression: the same listener subscribed twice is two independent subscriptions', async () => {
    const { followed } = follow(infoWith());
    const context = await activate(followed!.watch);
    const listener = vi.fn();
    const first = context.onManifestChange(listener);
    context.onManifestChange(listener);
    followed!.observed(edit(named('two')));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).toHaveBeenCalledTimes(2);
    first();
    followed!.observed(edit(named('three')));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('regression: context.manifest is deep-frozen when followed, and without a feed it is the launch\'s own object', async () => {
    const { followed } = follow(infoWith());
    const withFeed = await activate(followed!.watch);
    expect(Object.isFrozen(withFeed.manifest)).toBe(true);
    expect(Object.isFrozen(withFeed.manifest.services)).toBe(true);
    const without = await activate();
    expect(without.manifest).toBe(shared.manifest);
    expect(Object.isFrozen(shared.manifest)).toBe(false);
    expect(without.onManifestChange(vi.fn())()).toBeUndefined();
  });
});

describe('startup parity for .NET services', () => {
  const dotnetManifest = JSON.stringify({ version: 1, services: { api: { runtime: 'dotnet', command: 'dotnet run', port: 5000, role: 'frontend' } } });
  const planInfo = (bundleUrl: string | null) => infoWith({ manifestText: dotnetManifest, dotnet: bundleUrl === null ? { bundleUrl: null, reason: 'not installed' } : { bundleUrl } });

  it('regression: an edit that adds a .NET service without a bundle is not delivered, exactly as the plan declines it', () => {
    const plan = planLaunch(planInfo(null), DEFAULT_LAUNCHER_LABELS);
    expect(plan).toMatchObject({ kind: 'blocked', reason: 'declined', summary: DEFAULT_LAUNCHER_LABELS.declinedServices });
    const info = infoWith({ dotnet: { bundleUrl: null, reason: 'not installed' } });
    const { followed, reports } = follow(info);
    const listener = vi.fn();
    followed!.watch.subscribe(listener);
    followed!.observed(edit(dotnetManifest));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    expect(reports).toHaveLength(1);
    expect(usableManifest(dotnetManifest, { environment: null, projectId: PROJECT, dotnet: { bundleUrl: null, reason: 'not installed' } }).kind).toBe('declined');
  });

  it('with a bundle, the watch delivers exactly when the plan is ready', () => {
    const plan = planLaunch(planInfo('https://r/dotnet/'), DEFAULT_LAUNCHER_LABELS);
    const { followed } = follow(infoWith({ dotnet: { bundleUrl: 'https://r/dotnet/' } }));
    const listener = vi.fn();
    followed!.watch.subscribe(listener);
    followed!.observed(edit(dotnetManifest));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(plan.kind).toBe('ready');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('project paths', () => {
  it('regression: paths compare exactly after slash normalisation, case included', () => {
    expect(sameProjectPath('.builderforce\\builderforce.json', REL)).toBe(true);
    expect(sameProjectPath('.Builderforce/builderforce.json', REL)).toBe(false);
    expect(isProjectAncestor('.builderforce', REL)).toBe(true);
    expect(isProjectAncestor('.Builderforce', REL)).toBe(false);
    expect(isProjectAncestor('', REL)).toBe(false);
  });
});
