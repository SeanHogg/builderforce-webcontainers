/** The page header: the application's name, its environment and target, a tier badge, and the launch status. */
import { formatLabel, type LauncherLabels } from '../../labels.js';
import type { LaunchHeader } from '../launchPlan.js';
import { el, replaceChildren } from './dom.js';

/** The Builderforce mark, served beside the page's other files; decorative (the title is the accessible name). */
export const BRAND_MARK_SRC = '/launcher/brand-mark.png';

export type LaunchStatusTone = 'busy' | 'ok' | 'error';

export function createHeaderBar(labels: LauncherLabels) {
  const title = el('h1', { className: 'bf-title', text: labels.title });
  const meta = el('div', { className: 'bf-meta' });
  const status = el('p', { className: 'bf-status', attrs: { role: 'status', 'aria-live': 'polite' }, text: labels.loading });
  const root = el('header', { className: 'bf-header' }, [
    el('div', { className: 'bf-header-main' }, [el('img', { className: 'bf-brand-mark', attrs: { src: BRAND_MARK_SRC, alt: '', width: '24', height: '24' } }), title, meta]),
    status,
  ]);
  let shown: LaunchHeader | null = null;
  let current: { text: string; tone: LaunchStatusTone } = { text: labels.loading, tone: 'busy' };
  const setStatus = (text: string, tone: LaunchStatusTone = 'busy') => {
    status.textContent = text;
    status.dataset.tone = tone;
    current = { text, tone };
  };

  return {
    root,
    /** What the header shows: the launch's header (null until it answered) and the status line. */
    snapshot(): { header: LaunchHeader | null; status: { text: string; tone: LaunchStatusTone } } {
      return { header: shown, status: current };
    },
    setHeader(header: LaunchHeader): void {
      shown = header;
      title.textContent = header.name;
      document.title = `${header.name} · ${labels.title}`;
      const tier =
        header.tier === 'production' ? labels.tierProduction : header.tier === 'non-production' ? labels.tierNonProduction : null;
      replaceChildren(meta, [
        header.environment && el('span', { className: 'bf-chip', text: `${labels.environment}: ${header.environment}` }),
        header.target && el('span', { className: 'bf-chip', text: `${labels.target}: ${header.target}` }),
        tier && el('span', { className: `bf-badge bf-badge-${header.tier}`, text: tier }),
        header.runtimeVersion && el('span', { className: 'bf-chip bf-chip-version', text: formatLabel(labels.runtimeVersion, { version: header.runtimeVersion }) }),
      ]);
    },
    setStatus,
    setError(message: string): void {
      setStatus(formatLabel(labels.startFailed, { message }), 'error');
    },
  };
}

export type HeaderBar = ReturnType<typeof createHeaderBar>;
