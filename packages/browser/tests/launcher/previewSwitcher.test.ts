// @vitest-environment jsdom
/**
 * The preview's website switcher: hidden with fewer than two websites, a button per website
 * with its port and the default's tag, a not-serving website disabled with its state,
 * aria-pressed on the shown one, and the URL bar's reload / open-in-a-new-tab.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('the URL bar shows the framed address; open-in-new-tab goes through /preview, noopener, a new tab', () => {
    const { switcher, actions } = mount();
    switcher.render({ services: [web, docs], targetId: 'web', url: web.url! });
    expect(switcher.root.querySelector('.bf-addr')!.textContent).toBe(web.url);
    const open = switcher.root.querySelector<HTMLAnchorElement>('a')!;
    expect(open.getAttribute('href')).toBe(previewPageHref(web.url!));
    expect(open.target).toBe('_blank');
    expect(open.rel).toContain('noopener');
    expect(open.getAttribute('aria-label')).toBe(labels.openPreviewInNewTab);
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

  it('remembers nothing: no storage is written', () => {
    const { switcher } = mount();
    switcher.render({ services: [web, docs], targetId: 'docs', url: docs.url! });
    buttons(switcher.root)[0]!.click();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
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
