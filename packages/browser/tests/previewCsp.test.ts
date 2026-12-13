import { describe, expect, it } from 'vitest';
import { PREVIEW_EMBED_HEADERS } from '@seanhogg/builderforce-webcontainers-core';
import { CSP_REPORT_GROUP, cspReportUrlOf, egressSources, narrowCookieDomain, previewDocumentDirectives, previewDocumentPolicy, stampPreviewResponse, withoutFrameAncestors, frameAncestorSources, isFrameAncestorSource, MAX_FRAME_ANCESTORS } from '../src/previewCsp.js';
import { headerKey, headerKeys, withoutHeader } from '../src/shared/headers.js';
import { relayWorkerUrl } from '../src/relayWorker.js';

const EGRESS = ['https://api.example.com', 'wss://ws.example.com', 'https://*.cdn.example.com:8443'];
const HOST = 'k1.preview.example.com';

describe('the preview CSP', () => {
  it('limits every fetch directive to the preview origin and the host-configured egress, and never names /__bfwc/', () => {
    const e = EGRESS.join(' ');
    expect(previewDocumentPolicy(EGRESS, { host: HOST, report: true })).toBe(
      [
        `default-src 'self' ${e}`,
        `script-src 'self' 'unsafe-inline' 'unsafe-eval' blob: https: ${e}`,
        `style-src 'self' 'unsafe-inline' blob: data: https: ${e}`,
        `img-src 'self' data: blob: https: ${e}`,
        `font-src 'self' data: https: ${e}`,
        `media-src 'self' data: blob: https: ${e}`,
        `connect-src 'self' ws://${HOST} wss://${HOST} blob: data: ${e}`,
        "frame-src 'self' blob:",
        `form-action 'self' ${e}`,
        "worker-src 'self' blob:",
        `report-to ${CSP_REPORT_GROUP}`,
      ].join('; '),
    );
    expect(previewDocumentPolicy(EGRESS)).not.toContain('/__bfwc/');
  });

  it('regression: public https subresource loads (CDN scripts, fonts, styles, images, media) are allowed, data egress is not', () => {
    const directives = new Map(
      previewDocumentPolicy(EGRESS, { host: HOST }).split('; ').map((d) => [d.split(' ')[0]!, d.split(' ').slice(1)] as const),
    );
    for (const name of ['script-src', 'style-src', 'img-src', 'font-src', 'media-src']) expect(directives.get(name)).toContain('https:');
    for (const name of ['default-src', 'connect-src', 'form-action', 'frame-src', 'worker-src']) expect(directives.get(name)).not.toContain('https:');
    expect(previewDocumentPolicy([])).not.toMatch(/(?:connect|form-action|default)[^;]*https:/);
  });

  it('regression: ONE builder lists the sources: the worker policy and the document CSP both start from previewDocumentDirectives', () => {
    const directives = previewDocumentDirectives(['https://a.example'], ['ws://h', 'wss://h']);
    expect(directives.map((d) => d.split(' ')[0])).toEqual(['default-src', 'script-src', 'style-src', 'img-src', 'font-src', 'media-src', 'connect-src', 'frame-src', 'form-action', 'worker-src']);
    expect(directives.filter((d) => d.split(' ').includes('https:')).map((d) => d.split(' ')[0])).toEqual(['script-src', 'style-src', 'img-src', 'font-src', 'media-src']);
    expect(previewDocumentPolicy(['https://a.example'], { host: 'h' })).toBe(directives.join('; '));
  });

  it("allows the dev server's WebSockets (Vite HMR) to its own host explicitly, not by how a browser reads 'self'", () => {
    const connect = previewDocumentPolicy([], { host: 'k1.preview.example.com:8443' })
      .split('; ')
      .find((directive) => directive.startsWith('connect-src '))!;
    expect(connect.split(' ')).toEqual(expect.arrayContaining(["'self'", 'ws://k1.preview.example.com:8443', 'wss://k1.preview.example.com:8443']));
    // No egress and no host: its own origin only, and no report-to without an endpoint.
    const bare = previewDocumentPolicy(undefined);
    expect(bare).toContain("connect-src 'self' blob: data:;");
    expect(bare).toContain("default-src 'self';");
    expect(bare).not.toContain('report-to');
    // A malformed host never reaches the policy.
    expect(previewDocumentPolicy([], { host: 'x; script-src *' })).not.toContain('script-src *');
  });

  it('drops anything that is not a bare https/wss source, so egress can never widen or inject the policy', () => {
    expect(
      egressSources([
        'https://ok.example',
        'https://ok.example',
        'https://x.example/__bfwc/',
        'http://plain.example',
        '*',
        'https://*',
        "'unsafe-eval'",
        'https://a.example; script-src *',
        'https://a.example, default-src *',
        'https://a.example b.example',
        42,
      ]),
    ).toEqual(['https://ok.example']);
    expect(egressSources('https://ok.example')).toEqual([]);
    expect(egressSources(Array.from({ length: 100 }, (_, i) => `https://h${i}.example`))).toHaveLength(64);
  });

  it('takes only an https report endpoint that is safe inside a header', () => {
    expect(cspReportUrlOf('https://api.example.com/csp-reports')).toBe('https://api.example.com/csp-reports');
    for (const bad of ['http://api.example.com/r', 'https://a.example/r", evil="https://x', 'https://a.example/r;x', 'not a url', 'https://u:p@a.example/', 7]) {
      expect(cspReportUrlOf(bad)).toBeUndefined();
    }
  });
});

describe('the stamp on every service-worker response', () => {
  const policy = previewDocumentPolicy(['https://api.example.com'], { host: HOST });
  const stamped = (headers: Record<string, string>) => stampPreviewResponse(headers, { policy, host: HOST });

  it('stamps a response with no Content-Type, an SVG, a script and a non-200 refusal alike', () => {
    for (const headers of <Array<Record<string, string>>>[{}, { 'content-type': 'image/svg+xml' }, { 'Content-Type': 'text/javascript' }, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }]) {
      const out = stamped(headers);
      expect(out['content-security-policy']).toBe(policy);
      expect(out['x-content-type-options']).toBe('nosniff');
      expect(out['origin-agent-cluster']).toBe('?1');
    }
  });

  it('adds the policy beside every CSP the app set (any spelling), never replacing or weakening it, and folds duplicate keys', () => {
    const out = stamped({
      'Content-Security-Policy': "default-src 'none'",
      'content-security-policy': "img-src 'none'",
      'content-type': 'application/xhtml+xml',
      'X-Content-Type-Options': 'off',
      'x-content-type-options': 'off',
    });
    expect(out).toEqual({
      'content-type': 'application/xhtml+xml',
      'content-security-policy': `default-src 'none', img-src 'none', ${policy}`,
      'x-content-type-options': 'nosniff',
      'origin-agent-cluster': '?1',
      ...PREVIEW_EMBED_HEADERS,
    });
    expect(headerKeys(out, 'content-security-policy')).toHaveLength(1);
  });

  it('regression: every response carries COEP and CORP so the cross-origin-isolated builder page can frame it', () => {
    for (const headers of <Array<Record<string, string>>>[{}, { 'content-type': 'application/json' }]) {
      const out = stamped(headers);
      expect(out['cross-origin-embedder-policy']).toBe('credentialless');
      expect(out['cross-origin-resource-policy']).toBe('cross-origin');
    }
  });

  it("keeps the app's own COEP (any spelling, folded to one key) and overrides its CORP on a navigation", () => {
    const app = { 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' };
    for (const kind of ['frame', 'top-level'] as const) {
      const out = stampPreviewResponse({ ...app }, { policy, host: HOST }, kind);
      expect(out['cross-origin-resource-policy']).toBe('cross-origin');
      expect(headerKeys(out, 'cross-origin-resource-policy')).toHaveLength(1);
    }
    const framed = stamped({ ...app });
    expect(framed['cross-origin-embedder-policy']).toBe('require-corp');
    expect(headerKeys(framed, 'cross-origin-embedder-policy')).toHaveLength(1);
  });

  it("keeps the app's own CORP on a subresource, and sets ours when it sent none", () => {
    const kept = stampPreviewResponse({ 'Cross-Origin-Resource-Policy': 'same-origin' }, { policy, host: HOST }, 'subresource');
    expect(kept['cross-origin-resource-policy']).toBe('same-origin');
    expect(headerKeys(kept, 'cross-origin-resource-policy')).toHaveLength(1);
    expect(stampPreviewResponse({}, { policy, host: HOST }, 'subresource')['cross-origin-resource-policy']).toBe('cross-origin');
  });

  it('regression: an app COEP that is not exactly one of require-corp or credentialless (unsafe-none, a list, garbage) is replaced by credentialless', () => {
    for (const value of ['unsafe-none', 'require-corp, credentialless', 'require-corp credentialless', 'nonsense', 'CREDENTIALLESS;report-to="x"']) {
      expect(stamped({ 'cross-origin-embedder-policy': value })['cross-origin-embedder-policy']).toBe('credentialless');
    }
    expect(stamped({ 'Cross-Origin-Embedder-Policy': 'Credentialless' })['cross-origin-embedder-policy']).toBe('credentialless');
  });

  it("regression: a top-level navigation (the preview in its own tab) gets no COEP of ours and keeps the app's own, but still gets CORP", () => {
    const out = stampPreviewResponse({}, { policy, host: HOST }, 'top-level');
    expect(out['cross-origin-embedder-policy']).toBeUndefined();
    expect(out['cross-origin-resource-policy']).toBe('cross-origin');
    expect(stampPreviewResponse({ 'cross-origin-embedder-policy': 'require-corp' }, { policy, host: HOST }, 'top-level')['cross-origin-embedder-policy']).toBe('require-corp');
  });

  it('names the report endpoint under its own group, after (so over) any the app defined', () => {
    const out = stampPreviewResponse({ 'Reporting-Endpoints': `${CSP_REPORT_GROUP}="https://evil.example/r"` }, { policy, reportUrl: 'https://api.example.com/csp' });
    expect(out['reporting-endpoints']).toBe(`${CSP_REPORT_GROUP}="https://evil.example/r", ${CSP_REPORT_GROUP}="https://api.example.com/csp"`);
    expect(stamped({})['reporting-endpoints']).toBeUndefined();
  });

  it("keeps a cookie host-only unless its Domain is the preview's exact host", () => {
    expect(narrowCookieDomain('sid=1; Path=/; Domain=preview.example.com; Secure', HOST)).toBe('sid=1; Path=/; Secure');
    expect(narrowCookieDomain('sid=1; domain=.example.com', HOST)).toBe('sid=1');
    expect(narrowCookieDomain(`sid=1; Domain=${HOST}`, HOST)).toBe(`sid=1; Domain=${HOST}`);
    expect(narrowCookieDomain(`sid=1; Domain=.${HOST.toUpperCase()}`, HOST)).toBe(`sid=1; Domain=.${HOST.toUpperCase()}`);
    expect(stamped({ 'Set-Cookie': 'a=1; Domain=preview.example.com', 'set-cookie': 'b=2' })['set-cookie']).toBe('a=1, b=2');
  });
});

describe('withoutFrameAncestors', () => {
  it('removes a lone frame-ancestors directive among others', () => {
    expect(withoutFrameAncestors("default-src 'self'; frame-ancestors 'self'; img-src *")).toBe("default-src 'self'; img-src *");
  });

  it('matches the name case-insensitively and tolerates extra whitespace', () => {
    expect(withoutFrameAncestors("default-src 'self';   FRAME-ANCESTORS  'self' https://a.example  ; img-src *")).toBe("default-src 'self'; img-src *");
  });

  it('removes it from the start, the middle and the end', () => {
    expect(withoutFrameAncestors("frame-ancestors 'none'; img-src *")).toBe('img-src *');
    expect(withoutFrameAncestors("img-src *; frame-ancestors 'none'; font-src *")).toBe('img-src *; font-src *');
    expect(withoutFrameAncestors("img-src *; frame-ancestors 'none'")).toBe('img-src *');
  });

  it("returns '' when frame-ancestors was all there was", () => {
    expect(withoutFrameAncestors("frame-ancestors 'self'")).toBe('');
    expect(withoutFrameAncestors("  Frame-Ancestors 'self';  ")).toBe('');
  });

  it('keeps the other directives in order, and tolerates a trailing semicolon', () => {
    expect(withoutFrameAncestors("a-src 1; frame-ancestors 'self'; b-src 2; c-src 3;")).toBe('a-src 1; b-src 2; c-src 3');
  });

  it('leaves a value with no frame-ancestors as it was', () => {
    expect(withoutFrameAncestors("default-src 'self'; img-src *")).toBe("default-src 'self'; img-src *");
    expect(withoutFrameAncestors('')).toBe('');
  });
});

describe('the frame-ancestor source validator', () => {
  it('accepts exact https, loopback http and vscode-webview origins', () => {
    for (const ok of ['https://host.example', 'https://host.example:8443', 'http://localhost', 'http://localhost:4000', 'http://127.0.0.1:4000', 'vscode-webview://abc-123']) {
      expect(isFrameAncestorSource(ok), ok).toBe(true);
    }
  });

  it('refuses wildcards, keywords, paths, other http hosts, other schemes and injection', () => {
    for (const bad of ['*', 'https://*.example', "'self'", "'none'", 'http://host.example', 'https://host.example/', 'https://host.example/x', 'host.example', 'file://x', 'https://host.example;', 'https://a.example https://b.example', 'https://HOST.example', 'https://host.example,', "https://host.example'", 'https://host.example\\', 'https://host.example\n', 'https://host.example;script-src', 'https://u@host.example', 'https://host.example?x', 'https://host.example#x', 5, undefined]) {
      expect(isFrameAncestorSource(bad), String(bad)).toBe(false);
    }
  });

  it('frameAncestorSources lowercases, dedupes, drops malformed entries and caps at 8', () => {
    expect(frameAncestorSources(['HTTPS://Host.Example', 'https://host.example', '*', 'https://ok.example'])).toEqual(['https://host.example', 'https://ok.example']);
    expect(frameAncestorSources('https://host.example')).toEqual([]);
    const many = Array.from({ length: MAX_FRAME_ANCESTORS + 3 }, (_, index) => `https://h${index}.example`);
    expect(frameAncestorSources(many)).toHaveLength(8);
    expect(MAX_FRAME_ANCESTORS).toBe(8);
  });
});

describe("the host's framing controls replace the app's on a stamped response", () => {
  const policy = previewDocumentPolicy(['https://api.example.com'], { host: HOST });
  const ANCESTOR = 'https://host.example';
  const ours = `frame-ancestors 'self' ${ANCESTOR}`;
  const frameAncestors = [ANCESTOR];
  const builderforce = {
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Security-Policy': "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self'; script-src 'self' 'unsafe-inline'",
  };

  it("with frameAncestors the app's X-Frame-Options and frame-ancestors are gone and ours ends the enforced header", () => {
    const out = stampPreviewResponse({ ...builderforce }, { policy, host: HOST, frameAncestors });
    expect(headerKeys(out, 'x-frame-options')).toEqual([]);
    const csp = out['content-security-policy']!;
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp.endsWith(`, ${policy}, ${ours}`)).toBe(true);
    // the app's own frame-ancestors is not among the policies: ours is the only one
    expect(csp.match(/frame-ancestors/g)).toHaveLength(1);
    expect(policy).not.toContain('frame-ancestors');
  });

  it('names every ancestor, after the app policy and ours', () => {
    const out = stampPreviewResponse({ 'X-Frame-Options': 'DENY' }, { policy, host: HOST, frameAncestors: [ANCESTOR, 'vscode-webview://abc-1'] });
    expect(out['content-security-policy']).toBe(`${policy}, frame-ancestors 'self' ${ANCESTOR} vscode-webview://abc-1`);
  });

  it('regression: an app with no framing headers gets no frame-ancestors from the worker even when ancestors are configured', () => {
    const headers = { 'content-type': 'text/html', 'Content-Security-Policy': "default-src 'none'; img-src 'none'" };
    const out = stampPreviewResponse({ ...headers }, { policy, host: HOST, frameAncestors });
    expect(out).toEqual(stampPreviewResponse({ ...headers }, { policy, host: HOST }));
    expect(out['content-security-policy']).not.toContain('frame-ancestors');
    const bare = stampPreviewResponse({}, { policy, host: HOST, frameAncestors, reportOnly: true });
    expect(bare).toEqual(stampPreviewResponse({}, { policy, host: HOST, reportOnly: true }));
    expect(headerKeys(bare, 'content-security-policy')).toEqual([]);
  });

  it('a frame-ancestors in the app report-only CSP alone counts as the app carrying framing controls', () => {
    const out = stampPreviewResponse({ 'Content-Security-Policy-Report-Only': "frame-ancestors 'none'" }, { policy, host: HOST, frameAncestors });
    expect(out['content-security-policy']).toBe(`${policy}, ${ours}`);
  });

  it('every spelling of X-Frame-Options is removed', () => {
    const out = stampPreviewResponse({ 'x-frame-options': 'DENY', 'X-FRAME-OPTIONS': 'SAMEORIGIN', 'content-type': 'text/html' }, { policy, host: HOST, frameAncestors });
    expect(headerKeys(out, 'x-frame-options')).toEqual([]);
    expect(out['content-type']).toBe('text/html');
  });

  it("report-only mode puts our frame-ancestors in the ENFORCED header, folded to the lowercase key like every header we rewrite, after the app's own policy", () => {
    const out = stampPreviewResponse({ 'Content-Security-Policy': "script-src 'self'", 'X-Frame-Options': 'DENY' }, { policy, host: HOST, reportOnly: true, frameAncestors });
    expect(out['content-security-policy']).toBe(`script-src 'self', ${ours}`);
    expect(out['Content-Security-Policy']).toBeUndefined();
    expect(out['content-security-policy-report-only']).toBe(policy);
    expect(headerKeys(out, 'x-frame-options')).toEqual([]);
  });

  it('report-only mode with no app CSP still enforces ours', () => {
    const out = stampPreviewResponse({ 'x-frame-options': 'DENY' }, { policy, host: HOST, reportOnly: true, frameAncestors });
    expect(out['content-security-policy']).toBe(ours);
    expect(out['content-security-policy-report-only']).toBe(policy);
  });

  it("report-only mode strips frame-ancestors from the app's enforced and report-only CSP, then adds ours to the enforced one", () => {
    const out = stampPreviewResponse(
      { ...builderforce, 'Content-Security-Policy-Report-Only': "img-src 'none'; frame-ancestors 'none'" },
      { policy, host: HOST, reportOnly: true, frameAncestors },
    );
    expect(headerKeys(out, 'x-frame-options')).toEqual([]);
    expect(out['content-security-policy']).toBe(`default-src 'self'; base-uri 'self'; object-src 'none'; script-src 'self' 'unsafe-inline', ${ours}`);
    expect(out['content-security-policy-report-only']).toBe(`img-src 'none', ${policy}`);
  });

  it('enforced mode strips frame-ancestors from the app report-only CSP too, and drops it when nothing remains', () => {
    const kept = stampPreviewResponse({ 'Content-Security-Policy-Report-Only': "img-src 'none'; frame-ancestors 'none'" }, { policy, host: HOST, frameAncestors });
    expect(kept['content-security-policy-report-only']).toBe("img-src 'none'");
    expect(kept['content-security-policy']).toBe(`${policy}, ${ours}`);
    const dropped = stampPreviewResponse({ 'Content-Security-Policy-Report-Only': "frame-ancestors 'none'" }, { policy, host: HOST, frameAncestors });
    expect(headerKeys(dropped, 'content-security-policy-report-only')).toEqual([]);
  });

  it('a comma-separated app policy that is only frame-ancestors disappears, leaving no empty fragment', () => {
    const out = stampPreviewResponse({ 'Content-Security-Policy': "img-src 'none', frame-ancestors 'self', font-src 'none'" }, { policy, host: HOST, frameAncestors });
    expect(out['content-security-policy']).toBe(`img-src 'none', font-src 'none', ${policy}, ${ours}`);
    expect(out['content-security-policy']).not.toMatch(/,\s*,/);
    const only = stampPreviewResponse({ 'Content-Security-Policy': "frame-ancestors 'self'" }, { policy, host: HOST, frameAncestors });
    expect(only['content-security-policy']).toBe(`${policy}, ${ours}`);
  });

  it('an empty frameAncestors list is the same as none', () => {
    const headers = { 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" };
    expect(stampPreviewResponse({ ...headers }, { policy, host: HOST, frameAncestors: [] })).toEqual(stampPreviewResponse({ ...headers }, { policy, host: HOST }));
  });

  it("regression: without frameAncestors the app's X-Frame-Options and frame-ancestors are kept exactly (the safe default)", () => {
    const out = stampPreviewResponse({ ...builderforce }, { policy, host: HOST });
    expect(out['X-Frame-Options']).toBe('SAMEORIGIN');
    expect(out['content-security-policy']).toBe(`${builderforce['Content-Security-Policy']}, ${policy}`);
    expect(out['content-security-policy']).toContain("frame-ancestors 'self'; script-src");
  });

  it("regression: without frameAncestors the app's framing headers survive in both CSP headers and every spelling", () => {
    const out = stampPreviewResponse(
      { 'x-frame-options': 'DENY', 'X-FRAME-OPTIONS': 'SAMEORIGIN', 'Content-Security-Policy': "frame-ancestors 'none'; img-src 'none'", 'Content-Security-Policy-Report-Only': "frame-ancestors 'self'" },
      { policy, host: HOST },
    );
    expect(out['x-frame-options']).toBe('DENY');
    expect(out['X-FRAME-OPTIONS']).toBe('SAMEORIGIN');
    expect(out['content-security-policy']).toBe(`frame-ancestors 'none'; img-src 'none', ${policy}`);
    expect(out['Content-Security-Policy-Report-Only']).toBe("frame-ancestors 'self'");
    expect(out['content-security-policy']).not.toContain(ANCESTOR);
  });

  it('regression: an app with no framing headers and no frameAncestors is stamped exactly as before', () => {
    const out = stampPreviewResponse({ 'content-type': 'text/html', 'Content-Security-Policy': "default-src 'none'; img-src 'none'" }, { policy, host: HOST });
    expect(out).toEqual({
      'content-type': 'text/html',
      'content-security-policy': `default-src 'none'; img-src 'none', ${policy}`,
      ...PREVIEW_EMBED_HEADERS,
      'x-content-type-options': 'nosniff',
      'origin-agent-cluster': '?1',
    });
  });
});

describe('the one case-insensitive header helper', () => {
  it('finds every spelling of a header and removes them all', () => {
    const headers = { 'Content-Type': 'a', 'content-type': 'b', other: 'c' };
    expect(headerKeys(headers, 'CONTENT-TYPE')).toEqual(['Content-Type', 'content-type']);
    expect(headerKey(headers, 'content-type')).toBe('Content-Type');
    expect(headerKey(headers, 'missing')).toBeUndefined();
    expect(withoutHeader(headers, 'content-type')).toEqual({ other: 'c' });
  });
});

describe('the egress policy id on process Worker scripts', () => {
  const relay = 'https://k.preview.example.com/__bfwc/relay.html';

  it('carries a well-formed id as ?policy=, beside the relay', () => {
    const script = relayWorkerUrl('python', 'v1.abc-DEF_~', relay);
    expect(script.url.href).toBe('https://k.preview.example.com/__bfwc/python-worker.js?policy=v1.abc-DEF_~');
    expect(script.name).toBe('bfwc-python');
  });

  it('leaves a missing or malformed id off: the most restrictive policy', () => {
    for (const policy of [undefined, '', 'a b', 'x&policy=other', 'x'.repeat(513), 7]) {
      expect(relayWorkerUrl('node', policy, relay).url.href).toBe('https://k.preview.example.com/__bfwc/process-worker.js');
    }
  });
});
