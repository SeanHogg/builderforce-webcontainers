/**
 * What the preview service worker stamps on EVERY response it serves (make.md ›
 * PRD 31 §4 W10, controls 1 and 6, preview side). Pure: the worker and the
 * tests share it.
 *
 * - The Content-Security-Policy, whatever the response's Content-Type (or none):
 *   CSP is inert on a non-document, so stamping everything costs nothing and
 *   covers what a type check misses — a missing type, SVG, XHTML, a sniffed
 *   body. Its sources are the preview's own origin, `blob:`/`data:` where a
 *   directive needs them, and the egress the HOST configured for this origin
 *   (`relayConfig`) — never anything a preview or an attach message says.
 * - `X-Content-Type-Options: nosniff`, so a body is never run as a type it was
 *   not served as.
 * - `Origin-Agent-Cluster: ?1`: same-site sibling preview origins
 *   (`a.preview.example.com`, `b.preview.example.com`) never share an agent
 *   cluster, so `document.domain` cannot join them.
 * - EMBEDDING: `Cross-Origin-Embedder-Policy` (the app's own when it is exactly `require-corp` or `credentialless`, else
 *   `credentialless`; none of ours on a top-level navigation, the preview in its own tab) and `Cross-Origin-Resource-Policy`
 *   (`cross-origin` on every navigation; a subresource keeps the app's own, else `cross-origin`), so the cross-origin-isolated
 *   builder page can frame the response. The dev server adds them to its own HTML; a virtual server's responses get them here.
 * - A `Set-Cookie` `Domain=` broader than the preview's exact host is removed
 *   (the cookie stays host-only), so one application cannot set a cookie its
 *   same-site siblings receive. (Browsers drop `Set-Cookie` on responses a
 *   service worker builds anyway; this holds if one ever passes it on.)
 *
 * - FRAMING: the app's framing controls are REPLACED by the host's, never merely
 *   removed. An app's `X-Frame-Options`/`frame-ancestors` are written for its
 *   production origin (Next, Rails and Django forbid cross-origin framing), so left
 *   in place they blank every preview. But a service-worker partition is keyed by
 *   top-level SITE, so ANY same-site page (a user-published `evil.builderforce.ai`)
 *   can frame the preview URL and be served by this worker: stripping the app's
 *   controls and adding none would be clickjacking. So when the stamp carries
 *   `frameAncestors` (the host's allowed framers, vouched for by the embedder's
 *   `sw.js` gate through the worker URL: `relayConfig` `ancestors`), the app's
 *   `X-Frame-Options` (every spelling) and `frame-ancestors` (enforced and
 *   report-only CSP alike) are removed and `frame-ancestors 'self' <ancestors>` is
 *   ADDED to the ENFORCED CSP, even in report-only mode. This happens only to a
 *   response that carried framing controls: one that sent none is stamped as before
 *   (so a nested host the list does not name is not blocked by us). `'self'` because
 *   `frame-ancestors` checks every ancestor, including the app's own nested frames.
 *   Without `frameAncestors` (an older host, or a config naming none) the app's
 *   framing controls are left exactly as the app sent them: the safe default.
 *
 * The policy is ADDED as a further policy, never merged into or replacing the
 * app's own: browsers enforce every policy a response carries, so the result is
 * at least as strict as each — the app's stricter CSP survives, ours always applies.
 * The only thing removed is the app's framing controls, and only when ours replace them.
 */
import { PREVIEW_EMBED_HEADERS } from '@seanhogg/builderforce-webcontainers-core';
import { headerKeys, withoutHeader } from './shared/headers.js';

const COEP = 'cross-origin-embedder-policy';
const CORP = 'cross-origin-resource-policy';
/** The only embedder policies an app's own value may keep: anything else (`unsafe-none`, a list) cannot be framed by an isolated host. */
const EMBEDDER_POLICIES: ReadonlySet<string> = new Set(['require-corp', 'credentialless']);

/** An egress source the host may declare: an https or wss origin, optionally `*.`-wildcarded, no path. */
const EGRESS_SOURCE = /^(?:https|wss):\/\/(?:\*\.)?([a-z0-9.-]+)(?::\d{1,5})?$/i;

/** At most this many egress sources per preview; the rest are dropped (never widened to a wildcard). */
export const MAX_EGRESS = 64;

/** Whether `entry` is an egress source the host may declare (see {@link egressSources}). */
export function isEgressSource(entry: unknown): entry is string {
  const host = typeof entry === 'string' && EGRESS_SOURCE.exec(entry)?.[1];
  return !!host && host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label));
}

/**
 * Whether a query names any key more than once (`?egress=a&egress=b`). The host writes each key once, so a repeat is a
 * forged or mangled URL: `URLSearchParams.get` reads the first value while a server gate may read the last, so the two could
 * check different values. Worker URLs with a repeat are read as malformed.
 */
export function repeatsAKey(params: URLSearchParams): boolean {
  const seen = new Set<string>();
  for (const key of params.keys()) {
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
}

/** At most this many frame ancestors per preview; the rest are dropped. */
export const MAX_FRAME_ANCESTORS = 8;

const VSCODE_WEBVIEW_ORIGIN = /^vscode-webview:\/\/[a-z0-9-]+$/i;
const LOOPBACK_HTTP_HOSTS = new Set(['localhost', '127.0.0.1']);
/** Anything that is whitespace, a control character, a quote, a separator, a backslash or a wildcard. */
// eslint-disable-next-line no-control-regex
const FRAME_ANCESTOR_FORBIDDEN = /[\s\u0000-\u001f\u007f;,'"`\\*]/;
/** `scheme://host[:port]` with a plain lowercase hostname: no userinfo, path, query or fragment. */
const FRAME_ANCESTOR_ORIGIN = /^https?:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/;

/**
 * Whether `value` is an exact origin that may sit in `frame-ancestors`: `https://host[:port]`, `http://localhost|127.0.0.1[:port]`
 * or `vscode-webview://<id>`. No wildcard, path, keyword, quote or separator. The ONE validator: the runtime's relay config,
 * the launcher's `frameAncestors` option and the servers' `sw.js` gates all use it. Accepts lowercase only, like `URL.origin`: callers
 * that read a URL (the runtime, the gates) lowercase an entry first, as {@link frameAncestorSources} does.
 */
export function isFrameAncestorSource(value: unknown): value is string {
  // The raw string is checked first: the URL parser tolerates a wildcard, `;`, `,`, quotes and the like in a host, and
  // `origin === value` would then still hold. Nothing that could end or extend a CSP directive may pass.
  if (typeof value !== 'string' || FRAME_ANCESTOR_FORBIDDEN.test(value)) return false;
  if (VSCODE_WEBVIEW_ORIGIN.test(value)) return true;
  if (!FRAME_ANCESTOR_ORIGIN.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.origin !== value) return false;
  return url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HTTP_HOSTS.has(url.hostname));
}

/** The well-formed frame ancestors in `entries`, lowercased and deduplicated, at most {@link MAX_FRAME_ANCESTORS}; anything else is dropped. */
export function frameAncestorSources(entries: unknown): string[] {
  if (!Array.isArray(entries)) return [];
  const sources = new Set<string>();
  for (const entry of entries) {
    if (typeof entry !== 'string') continue;
    const lowered = entry.toLowerCase();
    if (isFrameAncestorSource(lowered)) sources.add(lowered);
    if (sources.size >= MAX_FRAME_ANCESTORS) break;
  }
  return [...sources];
}

/** A host (`name[:port]`) the policy may name for the preview's own WebSockets. */
const HOST = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/i;

/** The Reporting API group the policy's `report-to` names (`Reporting-Endpoints: bfwc-csp="<url>"`). */
export const CSP_REPORT_GROUP = 'bfwc-csp';

/** The well-formed egress sources in `egress`, deduplicated and lowercased; anything else (paths, keywords, quotes, `;`) is dropped. */
export function egressSources(egress: unknown): string[] {
  if (!Array.isArray(egress)) return [];
  const sources = new Set<string>();
  for (const entry of egress) {
    if (isEgressSource(entry)) sources.add(entry.toLowerCase());
    if (sources.size >= MAX_EGRESS) break;
  }
  return [...sources];
}

/** `value` when it is an absolute https URL that can sit in a header unquoted-safe (no quote, comma, semicolon or space); else undefined. */
export function cspReportUrlOf(value: unknown): string | undefined {
  if (typeof value !== 'string' || /["',;\s\\]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export interface PreviewPolicyOptions {
  /** The preview's own host (`key.preview.example.com[:port]`): its `ws:`/`wss:` are allowed explicitly (dev servers' HMR), not left to how a browser reads `'self'`. */
  host?: string;
  /** Add `report-to <CSP_REPORT_GROUP>` (only with a `Reporting-Endpoints` header naming it: see `stampPreviewResponse`). */
  report?: boolean;
}

/** One CSP directive: its name and sources, space-joined. */
const directive = (name: string, ...sources: string[]) => [name, ...sources].join(' ');

/**
 * The document policy's directives `default-src` to `worker-src`: the ONLY place that lists their sources. `out` is the
 * egress (already sanitized by the caller), `sockets` the preview's own `ws:`/`wss:` origins (already checked). Callers add
 * what is theirs (`frame-ancestors`, `report-to`). `style-src`, `font-src` and `media-src` are spelled out so
 * `default-src` does not refuse the inline styles every framework injects.
 *
 * SUBRESOURCE LOADS from the public web: `script-src`, `style-src`, `img-src`, `font-src` and `media-src` also allow
 * `https:`. The boundary that protects the host is the per-app ORIGIN (control 1: a preview shares nothing with the host or
 * its siblings), not a ban on loading a public CDN file; like other in-browser IDEs, a page may pull Tailwind, Google Fonts,
 * jsDelivr/unpkg/cdnjs files or a remote image. Fetch, XHR, WebSocket and form posts stay GATED: `default-src`,
 * `connect-src`, `form-action`, `frame-src` and `worker-src` list only the declared egress.
 *
 * Accepted residual: GET-based exfiltration through subresource URLs (an `img`/`script`/`link` query string) is not
 * prevented. It is accepted because each app's origin holds no session or secret to leak.
 */
export function previewDocumentDirectives(out: readonly string[], sockets: readonly string[]): string[] {
  return [
    directive('default-src', "'self'", ...out),
    directive('script-src', "'self'", "'unsafe-inline'", "'unsafe-eval'", 'blob:', 'https:', ...out),
    directive('style-src', "'self'", "'unsafe-inline'", 'blob:', 'data:', 'https:', ...out),
    directive('img-src', "'self'", 'data:', 'blob:', 'https:', ...out),
    directive('font-src', "'self'", 'data:', 'https:', ...out),
    directive('media-src', "'self'", 'data:', 'blob:', 'https:', ...out),
    directive('connect-src', "'self'", ...sockets, 'blob:', 'data:', ...out),
    directive('frame-src', "'self'", 'blob:'),
    directive('form-action', "'self'", ...out),
    directive('worker-src', "'self'", 'blob:'),
  ];
}

/** The policy preview responses get, for the host-configured `egress` (see {@link previewDocumentDirectives} for what it allows and why). */
export function previewDocumentPolicy(egress: unknown, options: PreviewPolicyOptions = {}): string {
  const sockets = options.host && HOST.test(options.host) ? [`ws://${options.host.toLowerCase()}`, `wss://${options.host.toLowerCase()}`] : [];
  return [...previewDocumentDirectives(egressSources(egress), sockets), ...(options.report ? [directive('report-to', CSP_REPORT_GROUP)] : [])].join('; ');
}

/** What the worker stamps: the policy, where its violations are reported, and the preview's exact host. */
export interface PreviewStamp {
  policy: string;
  /** `cspReportUrlOf`-checked; with it, `Reporting-Endpoints` names `CSP_REPORT_GROUP`. */
  reportUrl?: string;
  /** The preview origin's hostname: a cookie `Domain=` other than it is removed. */
  host?: string;
  /**
   * Stamp `policy` as `Content-Security-Policy-Report-Only` (the host's
   * `previewCspMode: 'report-only'`, migrations only): violations are reported,
   * nothing is blocked. The app's own policies are left as they are either way
   * (except its framing controls when `frameAncestors` replaces them). Framing is
   * the exception to report-only: our `frame-ancestors` is always enforced.
   */
  reportOnly?: boolean;
  /**
   * The pages allowed to frame the preview (`isFrameAncestorSource`-checked, from the worker URL's `ancestors`). Present and
   * non-empty: the app's framing controls are replaced by an enforced `frame-ancestors 'self' <these>` (see the file comment).
   * Absent or empty: the app's framing controls are kept untouched.
   */
  frameAncestors?: readonly string[];
}

/** `setCookie` with every `Domain=` attribute that is not exactly `host` removed (no host: every one). */
export function narrowCookieDomain(setCookie: string, host: string | undefined): string {
  return setCookie.replace(/;\s*domain\s*=\s*([^;,]*)/gi, (attribute, value: string) =>
    host !== undefined && value.trim().replace(/^\./, '').toLowerCase() === host.toLowerCase() ? attribute : '',
  );
}

/** Join every spelling of `name` in `headers` into one value (`, `-separated, as HTTP folds them). */
function joined(headers: Record<string, string>, name: string): string {
  return headerKeys(headers, name)
    .map((key) => headers[key]!.trim())
    .filter(Boolean)
    .join(', ');
}

/**
 * `policyValue` (one CSP header value: comma-separated policies of `;`-separated directives) without any `frame-ancestors`
 * directive (name case-insensitive, whitespace-tolerant). A policy left empty is dropped; '' when nothing remains.
 * A value naming no `frame-ancestors` is returned as it was (trimmed).
 */
export function withoutFrameAncestors(policyValue: string): string {
  if (!/frame-ancestors/i.test(policyValue)) return policyValue.trim();
  return policyValue
    .split(',')
    .map((policy) =>
      policy
        .split(';')
        .map((directive) => directive.trim())
        .filter((directive) => directive !== '' && directive.split(/\s+/)[0]!.toLowerCase() !== 'frame-ancestors')
        .join('; '),
    )
    .filter(Boolean)
    .join(', ');
}

/** What kind of request a response answers: a `top-level` navigation (the preview in its own tab), a `frame` navigation (the studio's iframe) or a `subresource`. */
export type StampRequest = 'top-level' | 'frame' | 'subresource';

/** `headers` stamped (see the file comment) for a `request` of that kind (default `frame`). Duplicate spellings of a header are folded into one lowercase key. */
export function stampPreviewResponse(headers: Record<string, string>, stamp: PreviewStamp, request: StampRequest = 'frame'): Record<string, string> {
  // Framing: with host-vouched ancestors the app's controls are replaced by ours; without, the app's are left as sent.
  // Only a response that actually carried framing controls (any X-Frame-Options, or a frame-ancestors in either CSP) has them replaced:
  // an app that sent none is stamped exactly as without ancestors, so a nested host the list does not name is never blocked by us.
  const appFraming =
    headerKeys(headers, 'x-frame-options').length > 0 ||
    /frame-ancestors/i.test(`${joined(headers, 'content-security-policy')} ${joined(headers, 'content-security-policy-report-only')}`);
  const framing = appFraming && stamp.frameAncestors && stamp.frameAncestors.length > 0 ? stamp.frameAncestors : undefined;
  const ours = framing ? `frame-ancestors 'self' ${framing.join(' ')}` : '';
  // Our policy goes into the enforced header, or (report-only mode) the report-only one; the app's stay where it put them.
  const cspHeader = stamp.reportOnly ? 'content-security-policy-report-only' : 'content-security-policy';
  const otherCspHeader = stamp.reportOnly ? 'content-security-policy' : 'content-security-policy-report-only';
  const existingCsp = framing ? withoutFrameAncestors(joined(headers, cspHeader)) : joined(headers, cspHeader);
  // The header this mode does not write is left exactly as the app sent it (keys and values) unless framing rewrites it:
  // it names a frame-ancestors to strip, or it is the enforced header (report-only mode) that must carry ours: framing is never report-only.
  const otherRaw = joined(headers, otherCspHeader);
  const rewriteOther = framing !== undefined && (/frame-ancestors/i.test(otherRaw) || stamp.reportOnly === true);
  const otherCsp = rewriteOther ? [withoutFrameAncestors(otherRaw), stamp.reportOnly ? ours : ''].filter(Boolean).join(', ') : '';
  const existingEndpoints = joined(headers, 'reporting-endpoints');
  const cookies = joined(headers, 'set-cookie');
  const appCoep = joined(headers, COEP).toLowerCase();
  const appCorp = joined(headers, CORP);
  const topLevel = request === 'top-level';
  let out = headers;
  const rewritten = [cspHeader, 'x-content-type-options', 'origin-agent-cluster', 'reporting-endpoints', 'set-cookie', CORP, ...(topLevel ? [] : [COEP])];
  if (framing) rewritten.push('x-frame-options');
  if (rewriteOther) rewritten.push(otherCspHeader);
  for (const name of rewritten) out = withoutHeader(out, name);
  // One rule: a header we write or rewrite is folded to its lowercase key; one we leave alone keeps the app's own spelling.
  if (otherCsp) out[otherCspHeader] = otherCsp;
  // A comma separates policies in one header value: each is enforced (or reported) on its own.
  out[cspHeader] = [existingCsp, stamp.policy, stamp.reportOnly ? '' : ours].filter(Boolean).join(', ');
  out['x-content-type-options'] = 'nosniff';
  out['origin-agent-cluster'] = '?1';
  // Embedding: the builder page is cross-origin isolated, and Chrome refuses to frame a document that carries no COEP of its own
  // (every virtual Node/Python server's response). COEP: the app's own when it is exactly `require-corp` or `credentialless`, else ours
  // (`unsafe-none`, a list or garbage would leave the document unframeable); a top-level navigation (the preview in its own tab) is left
  // as the app sent it, since isolating that tab would break the third-party embeds the app loads. CORP: ours on a navigation (it exists
  // to be framed), the app's own on any other response that sent one (its subresource policy stands), else ours.
  if (!topLevel) out[COEP] = EMBEDDER_POLICIES.has(appCoep) ? appCoep : PREVIEW_EMBED_HEADERS[COEP];
  out[CORP] = request !== 'subresource' || !appCorp ? PREVIEW_EMBED_HEADERS[CORP] : appCorp;
  if (stamp.reportUrl) {
    const endpoint = `${CSP_REPORT_GROUP}="${stamp.reportUrl}"`;
    out['reporting-endpoints'] = existingEndpoints ? `${existingEndpoints}, ${endpoint}` : endpoint;
  } else if (existingEndpoints) out['reporting-endpoints'] = existingEndpoints;
  if (cookies) out['set-cookie'] = narrowCookieDomain(cookies, stamp.host);
  return out;
}
