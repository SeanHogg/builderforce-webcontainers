/**
 * The preview's website switcher, at the top of the Preview panel: one button per website
 * (name, port, a "default" tag), the website count, and a URL bar with reload and open in a
 * new tab. Hidden while the project has fewer than two websites.
 *
 * It decides nothing about which website shows: `previewTarget.ts` owns that (`isPreviewable`
 * says who is serving, `defaultPreviewOf` who is the default, the selection who is chosen).
 * This component draws what it is given and reports a click. Nothing is remembered: every
 * launch starts on the default, and a choice lasts for that launch only.
 */
import { formatLabel, type LauncherLabels } from '../../labels.js';
import { previewPageHref } from '../../protocol.js';
import { defaultPreviewOf, isPreviewable, type PreviewableService } from '../previewTarget.js';
import { el, replaceChildren } from './dom.js';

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

/**
 * A website the switcher lists: a service that serves a page, or one that has a port and
 * is on its way (it shows its state, disabled). A database never is; a port-less one-shot never is.
 */
export function isSite(service: PreviewableService): boolean {
  return isPreviewable(service) || (service.type !== 'database' && service.port !== undefined);
}

export function createPreviewSwitcher(labels: LauncherLabels, actions: PreviewSwitcherActions) {
  const count = el('span', { className: 'bf-muted bf-sites-count' });
  const group = el('div', { className: 'bf-sites', attrs: { role: 'group', 'aria-label': labels.websiteSwitcher } });
  const address = el('span', { className: 'bf-addr bf-mono', attrs: { 'aria-label': labels.previewAddress } });
  const reload = el('button', { className: 'bf-iconbtn', attrs: { type: 'button', title: labels.reloadPreview, 'aria-label': labels.reloadPreview }, text: '↻' });
  reload.addEventListener('click', () => actions.reload());
  const open = el('a', { className: 'bf-iconbtn', attrs: { target: '_blank', rel: 'noopener noreferrer', title: labels.openPreviewInNewTab, 'aria-label': labels.openPreviewInNewTab }, text: '↗' });
  const bar = el('div', { className: 'bf-urlbar' }, [address, reload, open]);
  const root = el('div', { className: 'bf-switcher', attrs: { hidden: '' } }, [count, group, bar]);

  return {
    root,
    render(props: PreviewSwitcherProps): void {
      const sites = props.services.filter(isSite);
      root.hidden = sites.length < 2;
      if (root.hidden) return;
      const defaultId = defaultPreviewOf(props.services)?.id;
      // A click re-renders the buttons: focus goes back to the same site's button.
      const focused = typeof document === 'undefined' ? null : document.activeElement;
      const focusedSite = focused && group.contains(focused) ? focused.getAttribute('data-site') : null;
      count.textContent = formatLabel(labels.websitesCount, { count: sites.length });
      replaceChildren(
        group,
        sites.map((site) => {
          const serving = isPreviewable(site);
          const button = el(
            'button',
            { className: 'bf-site', attrs: { type: 'button', 'aria-pressed': String(site.id === props.targetId), 'data-site': site.id, ...(serving ? {} : { disabled: '' }) } },
            [
              el('span', { text: site.id }),
              site.port !== undefined && el('span', { className: 'bf-site-port bf-mono', text: `:${site.port}` }),
              site.id === defaultId && el('span', { className: 'bf-site-tag', text: labels.defaultSite }),
              !serving && el('span', { className: 'bf-site-state', text: site.state }),
            ],
          );
          if (serving) button.addEventListener('click', () => actions.select(site.id));
          return button;
        }),
      );
      if (focusedSite) (Array.from(group.children) as HTMLElement[]).find((node) => node.getAttribute('data-site') === focusedSite)?.focus();
      address.textContent = props.url ?? '';
      reload.disabled = !props.url;
      if (props.url) open.href = previewPageHref(props.url);
      else open.removeAttribute('href');
    },
  };
}

export type PreviewSwitcher = ReturnType<typeof createPreviewSwitcher>;
