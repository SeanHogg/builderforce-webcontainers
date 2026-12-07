/**
 * The main column's panels: the application (`app`: its preview and logs) and any a host plugin adds
 * (`../../plugin.ts`, a manifest's agents for one). While the application is the only panel the tab strip
 * stays hidden, so a launch without plugins looks exactly as it did. A plugin may ask to be the primary
 * panel; the page opens on it unless the person already picked a tab.
 */
import type { LauncherPanel } from '../../plugin.js';
import { el } from './dom.js';

export const APP_PANEL_ID = 'app';

interface Entry {
  tab: HTMLButtonElement;
  body: HTMLElement;
}

export function createPanelTabs(app: { title: string; element: HTMLElement }) {
  const strip = el('div', { className: 'bf-panel-tabs', attrs: { role: 'tablist', hidden: '' } });
  const bodies = el('div', { className: 'bf-panel-bodies' });
  const root = el('div', { className: 'bf-panels' }, [strip, bodies]);
  const entries = new Map<string, Entry>();
  let current = APP_PANEL_ID;
  let chosenByPerson = false;

  function show(id: string): void {
    if (!entries.has(id)) return;
    current = id;
    for (const [entryId, entry] of entries) {
      const selected = entryId === id;
      entry.tab.setAttribute('aria-selected', String(selected));
      entry.tab.tabIndex = selected ? 0 : -1;
      entry.body.hidden = !selected;
    }
  }

  function add(panel: LauncherPanel, options: { primary?: boolean } = {}): void {
    if (entries.has(panel.id)) throw new Error(`Panel "${panel.id}" is already shown.`);
    const tabId = `bf-tab-${entries.size}`;
    const bodyId = `bf-panel-${entries.size}`;
    const tab = el('button', { className: 'bf-panel-tab', attrs: { type: 'button', role: 'tab', id: tabId, 'aria-controls': bodyId }, text: panel.title });
    const body = el('section', { className: 'bf-panel-body', attrs: { role: 'tabpanel', id: bodyId, 'aria-labelledby': tabId } }, [panel.element]);
    tab.addEventListener('click', () => {
      chosenByPerson = true;
      show(panel.id);
    });
    tab.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      const ids = [...entries.keys()];
      const next = ids[(ids.indexOf(panel.id) + (event.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length]!;
      chosenByPerson = true;
      show(next);
      entries.get(next)!.tab.focus();
    });
    entries.set(panel.id, { tab, body });
    strip.append(tab);
    bodies.append(body);
    if (entries.size > 1) strip.hidden = false;
    show(options.primary && !chosenByPerson ? panel.id : current);
  }

  add({ id: APP_PANEL_ID, title: app.title, element: app.element });

  return {
    root,
    add,
    show,
    /** The panel in front. */
    current: () => current,
  };
}

export type PanelTabs = ReturnType<typeof createPanelTabs>;
