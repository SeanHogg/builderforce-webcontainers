// @vitest-environment jsdom
/**
 * Manifest changes for launcher plugins (`manifestWatch.ts`, `LauncherPluginContext.onManifestChange`): fed by the
 * launcher's one change stream (`liveSync.ts`), debounced, judged by `usableManifest`, delivered only when valid
 * and different.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LauncherPluginContext } from '../../src/launcher/plugin.js';
import { createManifestWatch, deepFreeze, MANIFEST_DEBOUNCE_MS, stableJson } from '../../src/launcher/page/manifestWatch.js';
import { activatePlugins, type SharedPluginContext } from '../../src/launcher/page/pluginHost.js';
import { followLiveSync } from '../../src/launcher/page/liveSync.js';
import { usableManifest } from '../../src/launcher/page/usableManifest.js';
import { planLaunch } from '../../src/launcher/page/launchPlan.js';
import { DEFAULT_LAUNCHER_LABELS } from '../../src/launcher/labels.js';
import { createPanelTabs } from '../../src/launcher/page/view/panelTabs.js';
import type { LaunchInfo, ProjectChange } from '../../src/launcher/protocol.js';

const REL = '.builderforce/builderforce.json';
const web = { runtime: 'node', command: 'npm run dev', port: 5173, role: 'frontend' };
const base = { version: 1, services: { web } };
const initial = { ...base, name: 'one' } as never;
const edit = (content: string): ProjectChange => ({ path: REL, content });
const named = (name: string) => JSON.stringify({ ...base, name });
const nameOf = (name: string) => ({ ...base, name });
const PROJECT = 'p0123456789abcdef01234567';

function watch(manifestRel = REL, environment = 'local') {
  const report = vi.fn();
  const manifests = createManifestWatch({ initial, manifestRel, fromFile: true, environment, projectId: PROJECT, dotnet: { bundleUrl: null, reason: 'x' }, report });
  return { manifests, report };
}

/** Whether the watch delivers `text` as an edit of the launch's manifest. */
function delivered(text: string, environment: string | null = null): boolean {
  const { manifests } = watch(REL, environment ?? 'local');
  const listener = vi.fn();
  manifests.subscribe(listener);
  manifests.observe(edit(text));
  vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
  return listener.mock.calls.length === 1;
}

const planInfo = (text: string, environment: string | null = null) => ({ projectId: PROJECT, projectDir: '/p', relayUrl: 'https://r/', previewOriginTemplate: 'https://{key}.x/', manifestText: text, manifestPath: '/p/.builderforce/builderforce.json', manifestRel: REL, manifestSource: 'file', environment, dotnet: { bundleUrl: null, reason: 'x' } }) as unknown as LaunchInfo;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('helpers', () => {
  it('stableJson ignores key order', () => {
    expect(stableJson({ a: 1, b: { c: 2, d: [1, { y: 1, x: 2 }] } })).toBe(stableJson({ b: { d: [1, { x: 2, y: 1 }], c: 2 }, a: 1 }));
    expect(stableJson({ a: 1 })).not.toBe(stableJson({ a: 2 }));
  });

  it('deepFreeze freezes nested objects and arrays', () => {
    const value = deepFreeze({ a: { b: [{ c: 1 }] } });
    expect(Object.isFrozen(value.a.b[0])).toBe(true);
  });

  it('usableManifest accepts a launchable manifest and refuses legacy, unparsed and error-bearing text', () => {
    const launch = { environment: null, projectId: PROJECT, dotnet: { bundleUrl: null, reason: 'x' } };
    expect(usableManifest(named('x'), launch).kind).toBe('ok');
    expect(usableManifest('{"name":"old"}', launch).kind).toBe('legacy');
    expect(usableManifest('{ nope', launch).kind).toBe('unparsed');
    const broken = usableManifest('{"version":1,"services":{"web":42}}', launch);
    expect(broken.kind).toBe('errors');
    // core's validator reports a non-object service as an `invalid-value` issue of the default `error` severity.
    expect(broken.issues.some((issue) => issue.severity === 'error' && issue.path === 'services.web')).toBe(true);
  });
});

describe('manifest watch', () => {
  it('a change fires the listener once, after the debounce, with the new manifest', () => {
    const { manifests } = watch();
    const listener = vi.fn();
    manifests.subscribe(listener);
    manifests.observe(edit(named('two')));
    manifests.observe(edit(named('three')));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS - 1);
    expect(listener).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(nameOf('three'));
    expect(manifests.current()).toEqual(nameOf('three'));
  });

  it('an unparsable edit is reported, does not fire, and leaves the last valid manifest current', () => {
    const { manifests, report } = watch();
    const listener = vi.fn();
    manifests.subscribe(listener);
    manifests.observe(edit('{ "version": 1, '));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    expect(report.mock.calls[0]![0]).toContain('would not launch');
    expect(manifests.current()).toEqual(initial);
  });

  it('regression: a manifest that is valid JSON but fails validation is reported and not delivered', () => {
    const { manifests, report } = watch();
    const listener = vi.fn();
    manifests.subscribe(listener);
    manifests.observe(edit('{"version":1,"services":{"web":42}}'));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledTimes(1);
    expect(manifests.current()).toEqual(initial);
  });

  it('regression: the watch delivers exactly the manifests the launch plan would launch, for the same environment', () => {
    const otherEnvironment = { ...nameOf('two'), environments: { local: { target: 'browser', tier: 'non-production' }, prod: { target: 'cloudflare', tier: 'production' } }, capabilities: { agents: { maxAgents: 1, tools: ['env.fs.read'], budget: { tokens: 1000 } } }, agents: { coordinator: { role: 'coordinator', triggers: [{ manual: true }] } } };
    const cases: [string, unknown, string | null][] = [
      ['valid', nameOf('two'), null],
      ['a non-object service', { version: 1, services: { web: 42 } }, null],
      ['non-blocking findings of another environment (the plan moves them to one info line)', otherEnvironment, null],
      ['an error in the launch\'s environment', { ...nameOf('two'), environments: { local: { target: 'bogus', tier: 'non-production' } } }, 'local'],
      ['an error only in another environment', { ...nameOf('two'), environments: { local: { target: 'browser', tier: 'non-production' }, prod: { target: 'cloudflare', tier: 'bogus' } } }, 'local'],
    ];
    for (const [label, manifest, environment] of cases) {
      const text = JSON.stringify(manifest);
      const plan = planLaunch(planInfo(text, environment), DEFAULT_LAUNCHER_LABELS);
      expect([label, delivered(text, environment)]).toEqual([label, plan.kind === 'ready']);
    }
    // The cases above that must be launchable and refused, whatever the validator says about the rest.
    expect(planLaunch(planInfo(JSON.stringify(nameOf('two'))), DEFAULT_LAUNCHER_LABELS).kind).toBe('ready');
    expect(planLaunch(planInfo(JSON.stringify(otherEnvironment)), DEFAULT_LAUNCHER_LABELS).kind).toBe('ready');
    expect(planLaunch(planInfo('{"version":1,"services":{"web":42}}'), DEFAULT_LAUNCHER_LABELS).kind).toBe('blocked');
  });

  it('regression: the existing plan messages are unchanged for legacy and unparsable text', () => {
    expect(planLaunch(planInfo('{"name":"old"}'), DEFAULT_LAUNCHER_LABELS)).toMatchObject({ kind: 'blocked', reason: 'legacy', summary: DEFAULT_LAUNCHER_LABELS.legacyManifest });
    expect(planLaunch(planInfo('{ nope'), DEFAULT_LAUNCHER_LABELS)).toMatchObject({ kind: 'blocked', reason: 'invalid', summary: DEFAULT_LAUNCHER_LABELS.invalidManifest });
    expect(planLaunch(planInfo('{"version":1,"services":{"web":42}}'), DEFAULT_LAUNCHER_LABELS).messages.some((message) => message.severity === 'error')).toBe(true);
  });

  it('an identical rewrite (key order, whitespace) does not fire', () => {
    const { manifests, report } = watch();
    const listener = vi.fn();
    manifests.subscribe(listener);
    manifests.observe(edit(JSON.stringify({ name: 'one', services: { web: { port: 5173, role: 'frontend', command: 'npm run dev', runtime: 'node' } }, version: 1 }, null, 2)));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  });

  it('a deleted manifest is reported and does not fire', () => {
    const { manifests, report } = watch();
    const listener = vi.fn();
    manifests.subscribe(listener);
    manifests.observe({ path: REL, deleted: true });
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('regression: removing the folder that holds the manifest reports the manifest as removed', () => {
    const { manifests, report } = watch();
    const listener = vi.fn();
    manifests.subscribe(listener);
    manifests.observe({ path: '.builderforce', deleted: true });
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    expect(report.mock.calls[0]![0]).toContain('removed');
    manifests.observe({ path: 'site', deleted: true });
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('regression: a non-UTF-8 (base64) manifest is reported, not dropped silently', () => {
    const { manifests, report } = watch();
    const listener = vi.fn();
    manifests.subscribe(listener);
    manifests.observe({ path: REL, base64: 'AAEC' });
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    expect(report.mock.calls[0]![0]).toContain('UTF-8');
  });

  it('regression: a skipped manifest is reported and clears the pending edit', () => {
    const { manifests, report } = watch();
    const listener = vi.fn();
    manifests.subscribe(listener);
    manifests.observe(edit(named('two')));
    manifests.observe({ path: REL, skipped: true });
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    expect(report.mock.calls[0]![0]).toContain('too large or outside the project');
  });

  it('regression: only the manifest\'s exact project path (in the disk's case) matches, never a nested copy or another case', () => {
    const { manifests } = watch();
    const listener = vi.fn();
    manifests.subscribe(listener);
    manifests.observe({ path: `site/${REL}`, content: named('nested') });
    manifests.observe({ path: 'builderforce.json', content: named('root') });
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    manifests.observe({ path: '.Builderforce/BuilderForce.json', content: named('cased') });
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    const root = watch('builderforce.json');
    const rootListener = vi.fn();
    root.manifests.subscribe(rootListener);
    root.manifests.observe({ path: 'builderforce.json', content: named('root') });
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(rootListener).toHaveBeenCalledTimes(1);
  });

  it('regression: a delivered manifest is deep-frozen so one listener cannot change what the others see', () => {
    const { manifests } = watch();
    let seen: { name?: string } | undefined;
    manifests.subscribe((next) => {
      expect(() => ((next as { name?: string }).name = 'hacked')).toThrow();
    });
    manifests.subscribe((next) => void (seen = next as { name?: string }));
    manifests.observe(edit(named('two')));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(seen?.name).toBe('two');
    expect(Object.isFrozen(manifests.current())).toBe(true);
  });

  it('regression: a failure inside observe is reported, never thrown into the change stream', () => {
    const { manifests, report } = watch();
    const poisoned = {
      get path(): string {
        throw new Error('bad path');
      },
    } as unknown as ProjectChange;
    expect(() => manifests.observe(poisoned)).not.toThrow();
    expect(report.mock.calls[0]![0]).toContain('bad path');
  });

  it('unsubscribing stops delivery', () => {
    const { manifests } = watch();
    const stays = vi.fn();
    const leaves = vi.fn();
    manifests.subscribe(stays);
    const unsubscribe = manifests.subscribe(leaves);
    unsubscribe();
    manifests.observe(edit(named('two')));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(leaves).not.toHaveBeenCalled();
    expect(stays).toHaveBeenCalledTimes(1);
  });

  it('a listener that throws is reported and the others still hear', () => {
    const { manifests, report } = watch();
    const heard = vi.fn();
    manifests.subscribe(() => {
      throw new Error('boom');
    });
    manifests.subscribe(heard);
    manifests.observe(edit(named('two')));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]![0]).toContain('boom');
  });

  it('ignores other files, and every file when the manifest was given as text', () => {
    const { manifests } = watch();
    const listener = vi.fn();
    manifests.subscribe(listener);
    manifests.observe({ path: 'src/index.ts', content: named('two') });
    const text = createManifestWatch({ initial, manifestRel: REL, fromFile: false, environment: 'local', projectId: PROJECT, dotnet: { bundleUrl: null, reason: 'x' }, report: vi.fn() });
    const textListener = vi.fn();
    text.subscribe(textListener);
    text.observe(edit(named('two')));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS * 2);
    expect(listener).not.toHaveBeenCalled();
    expect(textListener).not.toHaveBeenCalled();
  });

  it('dispose clears the pending re-read and drops listeners', () => {
    const { manifests } = watch();
    const listener = vi.fn();
    manifests.subscribe(listener);
    manifests.observe(edit(named('two')));
    manifests.dispose();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS * 2);
    expect(listener).not.toHaveBeenCalled();
    manifests.observe(edit(named('three')));
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('the one change stream, end to end', () => {
  const tabs = () => createPanelTabs({ title: 'App', element: document.createElement('div') });

  it('liveSync `observed` → manifest watch → the plugin\'s onManifestChange listener, via LaunchInfo.manifestRel', async () => {
    const info = { manifestRel: REL, manifestSource: 'file' } as LaunchInfo;
    const report = vi.fn();
    const manifests = createManifestWatch({ initial, manifestRel: info.manifestRel, fromFile: info.manifestSource !== 'override', environment: 'local', projectId: PROJECT, dotnet: { bundleUrl: null, reason: 'x' }, report });
    let handlers: { change(change: ProjectChange): void } | undefined;
    const client = {
      followChanges: vi.fn((given: { change(change: ProjectChange): void }) => {
        handlers = given;
        return new Promise<void>(() => undefined);
      }),
    };
    const sync = followLiveSync(client as never, { skipped: vi.fn(), error: vi.fn(), observed: (change) => manifests.observe(change) });
    let context!: LauncherPluginContext;
    const abort = new AbortController();
    await activatePlugins([{ id: 'workforce', url: '/p/w.js' }], { manifest: initial, environment: 'local', hasPreview: false, signal: abort.signal } as unknown as SharedPluginContext, tabs(), {
      importModule: async () => ({ activate: (given: LauncherPluginContext) => void (context = given) }),
      onFailure: vi.fn(),
      manifests,
    });
    const heard = vi.fn();
    context.onManifestChange(heard);

    handlers!.change({ path: 'src/a.ts', content: 'x' });
    handlers!.change({ path: REL, content: '{ nope' });
    handlers!.change({ path: REL, content: named('two') });
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith(nameOf('two'));
    expect(context.manifest).toEqual(nameOf('two'));

    abort.abort();
    handlers!.change({ path: REL, content: named('three') });
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(heard).toHaveBeenCalledTimes(1);
    sync.stop();
  });
});

describe('the plugin host', () => {
  const tabs = () => createPanelTabs({ title: 'App', element: document.createElement('div') });
  const sharedWith = (signal: AbortSignal) => ({ manifest: initial, environment: 'local', hasPreview: false, signal }) as unknown as SharedPluginContext;

  async function activate(shared: SharedPluginContext, manifests?: ReturnType<typeof watch>['manifests']) {
    let context!: LauncherPluginContext;
    await activatePlugins([{ id: 'agents', url: '/p/agents.js' }], shared, tabs(), {
      importModule: async () => ({ activate: (given: LauncherPluginContext) => void (context = given) }),
      onFailure: vi.fn(),
      ...(manifests ? { manifests } : {}),
    });
    return context;
  }

  it('context.manifest follows the latest valid manifest and onManifestChange delivers it', async () => {
    const { manifests } = watch();
    const context = await activate(sharedWith(new AbortController().signal), manifests);
    const listener = vi.fn();
    context.onManifestChange(listener);
    expect(context.manifest).toEqual(initial);
    manifests.observe(edit(named('two')));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).toHaveBeenCalledWith(nameOf('two'));
    expect(context.manifest).toEqual(nameOf('two'));
  });

  it('the launcher shutting down (signal abort) ends every subscription', async () => {
    const { manifests } = watch();
    const abort = new AbortController();
    const context = await activate(sharedWith(abort.signal), manifests);
    const listener = vi.fn();
    context.onManifestChange(listener);
    abort.abort();
    manifests.observe(edit(named('two')));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    expect(context.onManifestChange(listener)()).toBeUndefined();
  });

  it('regression: a plugin that never subscribes sees the launch manifest, unchanged, with or without a feed', async () => {
    const shared = sharedWith(new AbortController().signal);
    const without = await activate(shared);
    expect(without.manifest).toBe(initial); // no feed: the very object
    expect(without.onManifestChange(vi.fn())()).toBeUndefined();
    const { manifests } = watch();
    const withFeed = await activate(shared, manifests);
    expect(withFeed.manifest).toEqual(initial);
    expect(withFeed.environment).toBe('local');
    expect(withFeed.hasPreview).toBe(false);
    expect(withFeed.signal).toBe(shared.signal);
  });
});
