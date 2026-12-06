// @vitest-environment jsdom
/**
 * The preview's website switcher: hidden with fewer than two websites, a button per website
 * with its port and the default's tag, a not-serving website disabled with its state,
 * aria-pressed on the shown one, and the URL bar's reload / open-in-a-new-tab.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { packagePath } from './sourcePath.js';
import type { ServiceSnapshot } from '../../src/app/types.js';
import { DEFAULT_LAUNCHER_LABELS as labels, formatLabel } from '../../src/launcher/labels.js';
import { previewPageHref } from '../../src/launcher/protocol.js';
import { createLauncherView } from '../../src/launcher/page/view/launcherView.js';
import { createPreviewSwitcher } from '../../src/launcher/page/view/previewSwitcher.js';

function service(id: string, overrides: Partial<ServiceSnapshot> = {}): ServiceSnapshot {
  return { id, type: 'application', runtime: 'node', role: 'frontend', state: 'running', restarts: 0, ...overrides };
}
const web = service('web', { port: 3000, url: 'https://web-3000.preview.localhost/' });
const docs = service('docs', { port: 4321, url: 'https://docs-4321.preview.localhost/' });
const admin = service('admin', { port: 5173, state: 'preparing' });
const db = service('db', { type: 'database', runtime: 'pglite', port: 5432 });

afterEach(() => document.body.replaceChildren());

function mount() {
  const actions = { select: vi.fn(), reload: vi.fn() };
  const switcher = createPreviewSwitcher(labels, actions);
  document.body.append(switcher.root);
  return { switcher, actions };
}
const buttons = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLButtonElement>('.bf-site'));

describe('previewSwitcher', () => {
  it('is hidden with one website (a database is not one)', () => {
    const { switcher } = mount();
    switcher.render({ services: [web, db], targetId: 'web', url: web.url! });
    expect(switcher.root.hidden).toBe(true);
    switcher.render({ services: [web], targetId: 'web' });
    expect(switcher.root.hidden).toBe(true);
  });

  it('shows a button per website with its port, the default tag on the default only, and the count', () => {
    const { switcher } = mount();
    switcher.render({ services: [web, docs, admin, db], targetId: 'web', url: web.url! });
    expect(switcher.root.hidden).toBe(false);
    const list = buttons(switcher.root);
    expect(list.map((b) => b.dataset.site)).toEqual(['web', 'docs', 'admin']);
    expect(list[0]!.textContent).toContain(':3000');
    expect(list[0]!.textContent).toContain(labels.defaultSite);
    expect(list[1]!.textContent).not.toContain(labels.defaultSite);
    expect(switcher.root.querySelector('.bf-sites-count')!.textContent).toBe(formatLabel(labels.websitesCount, { count: 3 }));
    expect(switcher.root.querySelector('[role=group]')!.getAttribute('aria-label')).toBe(labels.websiteSwitcher);
  });

  it('a website that is not serving is disabled and shows its state', () => {
    const { switcher, actions } = mount();
    switcher.render({ services: [web, docs, admin], targetId: 'web', url: web.url! });
    const adminButton = buttons(switcher.root)[2]!;
    expect(adminButton.disabled).toBe(true);
    expect(adminButton.textContent).toContain('preparing');
    adminButton.click();
    expect(actions.select).not.toHaveBeenCalled();
  });

  it('marks the shown website with aria-pressed, and a click chooses another', () => {
    const { switcher, actions } = mount();
    switcher.render({ services: [web, docs], targetId: 'docs', url: docs.url! });
    expect(buttons(switcher.root).map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true']);
    buttons(switcher.root)[0]!.click();
    expect(actions.select).toHaveBeenCalledWith('web');
  });

  it('the default is the service marked preview, else the first website', () => {
    const { switcher } = mount();
    switcher.render({ services: [web, { ...docs, preview: true } as ServiceSnapshot], targetId: 'docs', url: docs.url! });
    const tagged = buttons(switcher.root).filter((b) => b.textContent!.includes(labels.defaultSite));
    expect(tagged.map((b) => b.dataset.site)).toEqual(['docs']);
  });

  it('regression: the URL bar has no open-in-new-tab link (the panel head has the one); the preview head link goes through /preview', () => {
    const { switcher } = mount();
    switcher.render({ services: [web, docs], targetId: 'web', url: web.url! });
    expect(switcher.root.querySelector('a')).toBeNull();
    const view = createLauncherView(document.createElement('div'), labels, { restart: vi.fn(), showLogs: vi.fn() });
    view.update([web, docs]);
    const head = view.preview.root.querySelector<HTMLAnchorElement>('.bf-panel-head a')!;
    expect(head.getAttribute('href')).toBe(previewPageHref(web.url!));
    expect(head.rel).toContain('noopener');
  });

  it('the URL bar shows the framed address and reloads', () => {
    const { switcher, actions } = mount();
    switcher.render({ services: [web, docs], targetId: 'web', url: web.url! });
    expect(switcher.root.querySelector('.bf-addr')!.textContent).toBe(web.url);
    const reload = switcher.root.querySelector<HTMLButtonElement>('button.bf-iconbtn')!;
    expect(reload.getAttribute('aria-label')).toBe(labels.reloadPreview);
    reload.click();
    expect(actions.reload).toHaveBeenCalledTimes(1);
  });

  it('keeps focus on the same website button across a re-render', () => {
    const { switcher } = mount();
    switcher.render({ services: [web, docs], targetId: 'web', url: web.url! });
    buttons(switcher.root)[1]!.focus();
    switcher.render({ services: [web, docs], targetId: 'docs', url: docs.url! });
    expect((document.activeElement as HTMLElement).dataset.site).toBe('docs');
  });

  it('regression: remembers nothing: the switcher and the launcher view never touch browser storage', () => {
    const page = packagePath('src/launcher/page/view');
    for (const file of ['previewSwitcher.ts', 'launcherView.ts']) {
      expect(readFileSync(join(page, file), 'utf8'), file).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
    }
  });

  it('regression: an API worker on a port is not listed; a role:site worker is; a permanently failed site is not', () => {
    const { switcher } = mount();
    const api = service('api', { role: 'backend', port: 8000, url: 'https://api-8000.preview.localhost/' });
    const site = service('marketing', { role: 'site' as never, port: 8080, url: 'https://m-8080.preview.localhost/' });
    const dead = service('old', { port: 9000, state: 'failed', error: { serviceId: 'old', phase: 'exit', message: 'x', willRestart: false } });
    switcher.render({ services: [web, api, site, dead], targetId: 'web', url: web.url! });
    expect(buttons(switcher.root).map((b) => b.dataset.site)).toEqual(['web', 'marketing']);
  });

  it('regression: an update keeps the same button nodes and patches them in place', () => {
    const { switcher } = mount();
    switcher.render({ services: [web, docs, admin], targetId: 'web', url: web.url! });
    const before = buttons(switcher.root);
    switcher.render({ services: [web, docs, { ...admin, state: 'running', url: 'https://admin-5173.preview.localhost/' }], targetId: 'docs', url: docs.url! });
    const after = buttons(switcher.root);
    expect(after).toEqual(before);
    after.forEach((node, index) => expect(node).toBe(before[index]));
    expect(after[2]!.disabled).toBe(false);
    expect(after[2]!.textContent).not.toContain('preparing');
    expect(after.map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
  });

  it('regression: a website joining or leaving adds or removes only its own button', () => {
    const { switcher } = mount();
    switcher.render({ services: [web, docs], targetId: 'web', url: web.url! });
    const [first, second] = buttons(switcher.root);
    switcher.render({ services: [web, docs, admin], targetId: 'web', url: web.url! });
    expect(buttons(switcher.root).slice(0, 2)).toEqual([first, second]);
    expect(buttons(switcher.root)).toHaveLength(3);
    switcher.render({ services: [web, admin], targetId: 'web', url: web.url! });
    expect(buttons(switcher.root).map((b) => b.dataset.site)).toEqual(['web', 'admin']);
    expect(buttons(switcher.root)[0]).toBe(first);
  });

  it('regression: when the focused button becomes disabled, focus moves to the shown website, else to the group', () => {
    const { switcher } = mount();
    switcher.render({ services: [web, docs], targetId: 'web', url: web.url! });
    buttons(switcher.root)[1]!.focus();
    switcher.render({ services: [web, { ...docs, state: 'preparing', url: undefined as unknown as string }], targetId: 'web', url: web.url! });
    expect((document.activeElement as HTMLElement).dataset.site).toBe('web');
    buttons(switcher.root)[0]!.focus();
    switcher.render({ services: [{ ...web, state: 'starting', url: undefined as unknown as string }, { ...docs, state: 'starting', url: undefined as unknown as string }], url: '' });
    expect(document.activeElement).toBe(switcher.root.querySelector('[role=group]'));
  });
});

describe('previewPanel loading', () => {
  it('regression: showLoading after a page was served is a no-op', () => {
    const view = createLauncherView(document.body, labels, { restart: vi.fn(), showLogs: vi.fn() });
    view.update([web]);
    const panel = document.createElement('section');
    panel.className = 'late-loading';
    view.preview.showLoading(panel);
    expect(document.querySelector('.late-loading')).toBeNull();
    expect(document.querySelector('iframe')!.getAttribute('src')).toBe(web.url);
  });
});

describe('launcherView preview switcher', () => {
  it('choosing a website in the switcher shows it in the frame and marks its card', () => {
    const view = createLauncherView(document.body, labels, { restart: vi.fn(), showLogs: vi.fn() });
    view.update([web, docs]);
    expect(document.querySelector('iframe')!.getAttribute('src')).toBe(web.url);
    document.querySelector<HTMLButtonElement>('[data-site="docs"]')!.click();
    expect(document.querySelector('iframe')!.getAttribute('src')).toBe(docs.url);
    expect(document.querySelector('[data-site="docs"]')!.getAttribute('aria-pressed')).toBe('true');
    const shown = Array.from(document.querySelectorAll('.bf-service[data-previewing="true"] .bf-shown'));
    expect(shown).toHaveLength(1);
    expect(shown[0]!.textContent).toBe(labels.shownInPreview);
  });
});
