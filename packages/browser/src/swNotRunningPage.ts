/**
 * The page a top-level navigation gets when the preview's worker has no port to serve it
 * (the tab that runs the preview is closed, or did not reconnect in time). A pure function
 * returning HTML, kept apart from the router like `launcher/labels.ts` keeps the launcher's
 * strings: English text in one place, every dynamic value escaped.
 *
 * It must render under the preview CSP the worker stamps on every response: no script and
 * no external resource, only an inline `<style>` (`'unsafe-inline'` is allowed for styles)
 * and a plain `<a href>` to retry.
 */

import { escapeHtml } from './shared/escapeHtml.js';
import { PREVIEW_NOT_RUNNING } from './shared/notRunningText.js';

/** Why no port could be found: no page was there to ask, or one was asked and did not answer in time. */
export type NotRunningReason = 'no-tab' | 'timeout';

/** The page's text, one object. */
export const NOT_RUNNING_LABELS = {
  title: PREVIEW_NOT_RUNNING,
  explain: 'This preview is served by the Builderforce tab that started it. That tab must stay open while you use the preview.',
  noTab: 'No Builderforce tab answered. Open the project in Builderforce again, then retry.',
  timeout: 'The Builderforce tab did not reconnect in time. Switch to it for a moment, then retry.',
  retry: 'Retry',
} as const;

export interface NotRunningPageInput {
  reason: NotRunningReason;
  /** Where Retry goes: a same-origin absolute path (`/__bfwc/<id>/?x=1`). Anything else retries the current URL (`href=""`). */
  retryPath?: string;
}

/** The "not running" HTML document. */
export function notRunningPage({ reason, retryPath }: NotRunningPageInput): string {
  const href = retryPath !== undefined && retryPath.startsWith('/') && !retryPath.startsWith('//') ? retryPath : '';
  const detail = reason === 'no-tab' ? NOT_RUNNING_LABELS.noTab : NOT_RUNNING_LABELS.timeout;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(NOT_RUNNING_LABELS.title)}</title>
<style>
:root { color-scheme: light dark; --bg: #f8fafc; --fg: #0f172a; --muted: #475569; --accent: #2563eb; --on-accent: #ffffff; }
@media (prefers-color-scheme: dark) { :root { --bg: #0b1220; --fg: #e2e8f0; --muted: #94a3b8; --accent: #3b82f6; } }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg); font: 16px/1.5 system-ui, sans-serif; }
main { max-width: 32rem; padding: 2rem; }
h1 { font-size: 1.25rem; margin: 0 0 .75rem; }
p { margin: 0 0 .75rem; color: var(--muted); }
a { display: inline-block; margin-top: .5rem; padding: .5rem 1rem; border-radius: .5rem; background: var(--accent); color: var(--on-accent); text-decoration: none; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(NOT_RUNNING_LABELS.title)}</h1>
<p>${escapeHtml(NOT_RUNNING_LABELS.explain)}</p>
<p>${escapeHtml(detail)}</p>
<a href="${escapeHtml(href)}">${escapeHtml(NOT_RUNNING_LABELS.retry)}</a>
</main>
</body>
</html>
`;
}
