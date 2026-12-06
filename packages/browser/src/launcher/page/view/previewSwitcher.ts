/**
 * The preview's website switcher, at the top of the Preview panel: one button per website
 * (name, port, a "default" tag), the website count, and a URL bar with reload. Hidden while
 * the project has fewer than two websites.
 *
 * It decides nothing about which website shows: `previewTarget.ts` owns that (`isSite` says
 * what is a website, `isPreviewable` who is serving, `defaultPreviewOf` who is the default, the
 * selection who is chosen). This component draws what it is given and reports a click. Nothing
 * is remembered: every launch starts on the default, and a choice lasts for that launch only.
 *
 * Buttons are kept per site (keyed by `data-site`) and patched in place: a site joining or
 * leaving adds or removes one button, every other update changes text and attributes only.
 */
import { formatLabel, type LauncherLabels } from '../../labels.js';
import { defaultPreviewOf, isPreviewable, isSite, type PreviewableService } from '../previewTarget.js';
import { el } from './dom.js';
import { stateText } from './serviceText.js';

export interface PreviewSwitcherProps {
  /** Every service the runtime reports. */
  services: readonly PreviewableService[];
  /** The website the frame shows now. */
  targetId?: string;
  /** Its address (the framed origin). */
  url?: string;
}

export interface PreviewSwitcherActions {
  select(serviceId: string): void;
  reload(): void;
}

interface SiteButton {
  button: HTMLButtonElement;
  name: HTMLElement;
  port: HTMLElement;
  tag: HTMLElement;
  state: HTMLElement;
  serving: boolean;
}

const setText = (node: HTMLElement, text: string) => {
  if (node.textContent !== text) node.textContent = text;
  node.hidden = text === '';
};

export function createPreviewSwitcher(labels: LauncherLabels, actions: PreviewSwitcherActions) {
  const count = el('span', { className: 'bf-muted bf-sites-count' });
  const group = el('div', { className: 'bf-sites', attrs: { role: 'group', 'aria-label': labels.websiteSwitcher, tabindex: '-1' } });
  const address = el('span', { className: 'bf-addr bf-mono', attrs: { 'aria-label': labels.previewAddress } });
  const reload = el('button', { className: 'bf-iconbtn', attrs: { type: 'button', title: labels.reloadPreview, 'aria-label': labels.reloadPreview }, text: '↻' });
  reload.addEventListener('click', () => actions.reload());
  const bar = el('div', { className: 'bf-urlbar' }, [address, reload]);
  const root = el('div', { className: 'bf-switcher', attrs: { hidden: '' } }, [count, group, bar]);
  const entries = new Map<string, SiteButton>();
  let drawn: string | undefined;

  function entryOf(id: string): SiteButton {
    let entry = entries.get(id);
    if (entry) return entry;
    const name = el('span', { text: id });
    const port = el('span', { className: 'bf-site-port bf-mono' });
    const tag = el('span', { className: 'bf-site-tag' });
    const state = el('span', { className: 'bf-site-state' });
    const button = el('button', { className: 'bf-site', attrs: { type: 'button', 'data-site': id } }, [name, port, tag, state]);
    const made: SiteButton = { button, name, port, tag, state, serving: false };
    button.addEventListener('click', () => {
      if (made.serving) actions.select(id);
    });
    entries.set(id, made);
    entry = made;
    return entry;
  }

  return {
    root,
    render(props: PreviewSwitcherProps): void {
      const sites = props.services.filter(isSite);
      root.hidden = sites.length < 2;
      if (root.hidden) {
        drawn = undefined;
        return;
      }
      const defaultId = defaultPreviewOf(props.services)?.id;
      const signature = JSON.stringify([props.targetId, props.url, defaultId, sites.map((site) => [site.id, site.port, site.state, isPreviewable(site)])]);
      if (signature === drawn) return;
      drawn = signature;

      const focused = typeof document === 'undefined' ? null : document.activeElement;
      const focusedSite = focused && group.contains(focused) ? focused.closest('[data-site]')?.getAttribute('data-site') ?? null : null;
      count.textContent = formatLabel(labels.websitesCount, { count: sites.length });

      const ids = new Set(sites.map((site) => site.id));
      for (const [id, entry] of entries) {
        if (ids.has(id)) continue;
        entry.button.remove();
        entries.delete(id);
      }
      sites.forEach((site, index) => {
        const entry = entryOf(site.id);
        entry.serving = isPreviewable(site);
        setText(entry.port, site.port !== undefined ? `:${site.port}` : '');
        setText(entry.tag, site.id === defaultId ? labels.defaultSite : '');
        setText(entry.state, entry.serving ? '' : stateText(labels, site.state));
        entry.button.disabled = !entry.serving;
        entry.button.setAttribute('aria-pressed', String(site.id === props.targetId));
        if (group.children[index] !== entry.button) group.insertBefore(entry.button, group.children[index] ?? null);
      });

      // A button that was focused and is now disabled (or gone) loses focus: it goes to the shown website, else the group.
      if (focusedSite) {
        const same = entries.get(focusedSite)?.button;
        if (same && !same.disabled) {
          if (document.activeElement !== same) same.focus();
        } else {
          const shown = props.targetId === undefined ? undefined : entries.get(props.targetId)?.button;
          (shown && !shown.disabled ? shown : group).focus();
        }
      }
      address.textContent = props.url ?? '';
      reload.disabled = !props.url;
    },
  };
}

export type PreviewSwitcher = ReturnType<typeof createPreviewSwitcher>;
