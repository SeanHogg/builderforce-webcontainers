/**
 * The preview: one service in a frame (the default frontend, or the website chosen in the
 * switcher or on its card), with a link that opens it in its own tab — through this origin's
 * `/preview` page, which frames it there: a top-level tab on the preview origin itself has no
 * service worker (another storage partition), so it could not load. A polite live
 * region says when a chosen service stopped and the preview went back to the default.
 *
 * While no service serves a page, the body can hold the loading panel (`showLoading`); it
 * gives way to the frame the first time a page is served and never comes back.
 */
import type { LauncherLabels } from '../../labels.js';
import { previewPageHref } from '../../protocol.js';
import { el, replaceChildren } from './dom.js';
import { createPreviewSwitcher, type PreviewSwitcherProps } from './previewSwitcher.js';

export interface PreviewPanelActions {
  /** The user chose a website in the switcher. */
  select?(serviceId: string): void;
}

export function createPreviewPanel(labels: LauncherLabels, actions: PreviewPanelActions = {}) {
  const emptyBody = () => [el('p', { className: 'bf-empty', text: labels.noPreview })];
  const body = el('div', { className: 'bf-preview-body' }, emptyBody());
  const link = el('a', { className: 'bf-link', attrs: { target: '_blank', rel: 'noopener noreferrer', hidden: '' }, text: labels.openInNewTab });
  const title = el('h2', { text: labels.preview });
  const notice = el('p', { className: 'bf-note', attrs: { role: 'status', 'aria-live': 'polite' } });
  const switcher = createPreviewSwitcher(labels, {
    select: (serviceId) => actions.select?.(serviceId),
    reload: () => {
      const frame = body.querySelector('iframe');
      if (!frame || !shown) return;
      try {
        frame.contentWindow!.location.reload();
      } catch {
        // The framed page is on another origin (or not loaded): its location is not ours to reload. Changing only a #fragment would not
        // reload a frame, so blank it and put the address back on the next task: a real navigation.
        const url = shown;
        frame.setAttribute('src', 'about:blank');
        setTimeout(() => {
          if (shown === url && frame.isConnected) frame.setAttribute('src', url);
        }, 0);
      }
    },
  });
  const root = el('section', { className: 'bf-panel bf-preview', attrs: { 'aria-label': labels.preview } }, [
    el('div', { className: 'bf-panel-head' }, [title, link]),
    switcher.root,
    notice,
    body,
  ]);
  let shown: string | undefined;
  let loading: HTMLElement | undefined;

  return {
    root,
    /** Show `url` (the service `serviceId` serves); undefined clears the frame. `note` (or none) is the live notice beside it. */
    show(url: string | undefined, serviceId?: string, note?: string): void {
      if (notice.textContent !== (note ?? '')) notice.textContent = note ?? '';
      if (url === shown) return;
      shown = url;
      if (!url) {
        link.hidden = true;
        title.textContent = labels.preview;
        replaceChildren(body, loading ? [loading] : emptyBody());
        return;
      }
      loading = undefined;
      link.href = previewPageHref(url);
      link.hidden = false;
      title.textContent = serviceId ? `${labels.preview} · ${serviceId}` : labels.preview;
      replaceChildren(body, [el('iframe', { className: 'bf-frame', attrs: { src: url, title: serviceId ?? labels.preview } })]);
    },
    /** Put `panel` (the loading panel) in the body until a page is served. A no-op once one was. */
    showLoading(panel: HTMLElement): void {
      if (shown) return;
      loading = panel;
      replaceChildren(body, [panel]);
    },
    /** The website switcher's state (hidden with fewer than two websites). */
    sites(props: PreviewSwitcherProps): void {
      switcher.render(props);
    },
  };
}

export type PreviewPanel = ReturnType<typeof createPreviewPanel>;
