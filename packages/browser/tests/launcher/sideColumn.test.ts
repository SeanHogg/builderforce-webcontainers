// @vitest-environment jsdom
/**
 * The launcher's side column decides its content from the plan's services and the active tab (`sideColumnPolicy.ts`),
 * panelTabs announces tab changes, and a plugin sees them through `activeTabFor`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LAUNCHER_LABELS } from '../../src/launcher/labels.js';
import { activeTabFor } from '../../src/launcher/page/pluginHost.js';
import { createLauncherView } from '../../src/launcher/page/view/launcherView.js';
import { createPanelTabs } from '../../src/launcher/page/view/panelTabs.js';
import { createProblemsPanel } from '../../src/launcher/page/view/problemsPanel.js';
import { sideSectionsOf } from '../../src/launcher/page/view/sideColumnPolicy.js';

const labels = DEFAULT_LAUNCHER_LABELS;

afterEach(() => document.body.replaceChildren());

describe('sideSectionsOf', () => {
  it('regression: no Services section when the plan runs no services, on any tab; with nothing to act on the column collapses', () => {
    for (const activeTabId of ['app', 'agents:agents']) {
      expect(sideSectionsOf({ serviceCount: 0, activeTabId, issueCount: 0 })).toEqual({ services: false, issues: false, collapsed: true });
    }
  });

  it('issues stay when there is something to act on', () => {
    expect(sideSectionsOf({ serviceCount: 0, activeTabId: 'agents:agents', issueCount: 2 })).toEqual({ services: false, issues: true, collapsed: false });
  });

  it('regression: Services show on the Agents tab (and every tab) when the plan runs services', () => {
    for (const activeTabId of ['app', 'agents:agents']) {
      expect(sideSectionsOf({ serviceCount: 2, activeTabId, issueCount: 0 })).toEqual({ services: true, issues: true, collapsed: false });
    }
  });
});

describe('panelTabs onChange', () => {
  const panel = (id: string) => ({ id, title: id, element: document.createElement('div') });

  it('fires with the new tab when the active tab changes, not for the same tab, and stops after unsubscribe', () => {
    const tabs = createPanelTabs({ title: 'App', element: document.createElement('div') });
    tabs.add(panel('agents:agents'));
    const heard = vi.fn();
    const stop = tabs.onChange(heard);
    tabs.show('agents:agents');
    tabs.show('agents:agents');
    expect(heard.mock.calls).toEqual([['agents:agents']]);
    tabs.show('app');
    expect(heard).toHaveBeenLastCalledWith('app');
    stop();
    tabs.show('agents:agents');
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('regression: a listener that throws is reported, and the tab still switches and the other listeners still run', () => {
    const reported: unknown[] = [];
    const tabs = createPanelTabs({ title: 'App', element: document.createElement('div') }, { onListenerError: (error) => reported.push(error) });
    tabs.add(panel('agents:agents'));
    const boom = new Error('boom');
    tabs.onChange(() => {
      throw boom;
    });
    const after = vi.fn();
    tabs.onChange(after);
    tabs.show('agents:agents');
    expect(tabs.current()).toBe('agents:agents');
    expect(reported).toEqual([boom]);
    expect(after).toHaveBeenCalledWith('agents:agents');
  });

  it('regression: a throwing listener registered with owner x is reported with owner x and the tab it was switched to', () => {
    const reported: Array<{ tabId: string; owner?: string }> = [];
    const tabs = createPanelTabs({ title: 'App', element: document.createElement('div') }, { onListenerError: (_error, where) => reported.push(where) });
    tabs.add(panel('agents:agents'));
    tabs.onChange(() => {
      throw new Error('boom');
    }, 'x');
    tabs.show('agents:agents');
    expect(reported).toEqual([{ tabId: 'agents:agents', owner: 'x' }]);
  });

  it('a plugin sees its own panels under the ids it added them with', () => {
    const tabs = createPanelTabs({ title: 'App', element: document.createElement('div') });
    tabs.add(panel('agents:main'));
    const seen = activeTabFor('agents', tabs);
    const heard = vi.fn();
    seen.onChange(heard);
    tabs.show('agents:main');
    expect(seen.current()).toBe('main');
    tabs.show('app');
    expect(heard.mock.calls).toEqual([['main'], ['app']]);
    expect(seen.current()).toBe('app');
  });
});

describe('problemsPanel onChange and count', () => {
  it('notifies every listener, stops after unsubscribe, and counts only what needs action (no info lines)', () => {
    const problems = createProblemsPanel(labels);
    const first = vi.fn();
    const second = vi.fn();
    const stop = problems.onChange(first);
    problems.onChange(second);
    problems.add({ severity: 'info', kind: 'issue', text: 'fyi' });
    expect(problems.count()).toBe(0);
    problems.add({ severity: 'warning', kind: 'issue', text: 'w' });
    problems.setSummary('blocked');
    expect(problems.count()).toBe(2);
    expect(first).toHaveBeenCalledTimes(3);
    stop();
    problems.add({ severity: 'error', kind: 'issue', text: 'e' });
    expect(first).toHaveBeenCalledTimes(3);
    expect(second).toHaveBeenCalledTimes(4);
  });
});

describe('launcher view side column', () => {
  const mount = () => {
    const container = document.createElement('div');
    document.body.append(container);
    const view = createLauncherView(container, labels, { restart: () => undefined, showLogs: () => undefined });
    return { view, side: container.querySelector<HTMLElement>('.bf-column-side')!, layout: container.querySelector<HTMLElement>('.bf-layout')! };
  };

  it('regression: a plan with no services hides Services and collapses the column; a warning brings Issues back', () => {
    const { view, side, layout } = mount();
    view.setServiceCount(0);
    expect(view.services.root.hidden).toBe(true);
    expect(side.hidden).toBe(true);
    expect(layout.classList.contains('bf-layout-solo')).toBe(true);
    view.problems.add({ severity: 'warning', kind: 'issue', text: 'x' });
    expect(side.hidden).toBe(false);
    expect(view.services.root.hidden).toBe(true);
    expect(view.problems.root.hidden).toBe(false);
    expect(layout.classList.contains('bf-layout-solo')).toBe(false);
  });

  it('regression: an info-only promotion line does not keep the column open', () => {
    const { view, side } = mount();
    view.setServiceCount(0);
    view.problems.add({ severity: 'info', kind: 'issue', text: 'Promoting to prod will need attention (1 to review).' });
    expect(side.hidden).toBe(true);
  });

  it('regression: Services stay visible on the Agents tab when the plan runs services', () => {
    const { view, side } = mount();
    view.panels.add({ id: 'agents:agents', title: 'Agents', element: document.createElement('div') });
    view.setServiceCount(1);
    view.panels.show('agents:agents');
    expect(view.panels.current()).toBe('agents:agents');
    expect(view.services.root.hidden).toBe(false);
    expect(view.problems.root.hidden).toBe(false);
    expect(side.hidden).toBe(false);
  });

  it('before the plan says how many services it has, the side column shows everything, as it always did', () => {
    const { view, side } = mount();
    expect(side.hidden).toBe(false);
    expect(view.services.root.hidden).toBe(false);
  });

  it('regression: a throwing tab listener shows up as an issue naming the plugin that registered it and the tab', () => {
    const { view } = mount();
    view.panels.add({ id: 'agents:agents', title: 'Agents', element: document.createElement('div') });
    view.panels.onChange(() => {
      throw new Error('listener failed');
    }, 'agents');
    view.panels.show('agents:agents');
    expect(view.problems.snapshot().messages).toContainEqual(
      expect.objectContaining({ severity: 'warning', subject: 'agents:agents', text: labels.tabListenerFailed.replace('{plugin}', 'agents').replace('{message}', 'listener failed') }),
    );
  });

  it('a page-owned listener that throws is named by the launcher, not left anonymous', () => {
    const { view } = mount();
    view.panels.add({ id: 'agents:agents', title: 'Agents', element: document.createElement('div') });
    view.panels.onChange(() => {
      throw new Error('x');
    });
    view.panels.show('agents:agents');
    expect(view.problems.snapshot().messages.some((message) => message.text.startsWith(labels.title))).toBe(true);
  });
});
