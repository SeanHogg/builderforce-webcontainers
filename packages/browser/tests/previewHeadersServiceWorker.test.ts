/**
 * regression: the shipped `sw.js` CSP (`default-src 'none'; connect-src 'self'`) forbade the worker's own CDN module cache
 * `fetch()`es (`https://esm.sh/...`, a custom `cdn`, the package proxy), so a preview came up empty with `net::ERR_FAILED`.
 * The worker's `connect-src` now carries the package CDN's origins (`cdn=`) its own script URL carries, and nothing else of
 * the egress: the worker fetches only its own origin and the CDN.
 */
import { describe, expect, it } from 'vitest';
import { serviceWorkerHeaders } from '../src/launcher/server/previewHeaders.js';
import { isEgressSource, previewHeaders, repeatsAKey, serviceWorkerConfigOf, serviceWorkerCsp } from '../src/previewHeaders.js';
import { MAX_EGRESS } from '../src/previewCsp.js';
import { relayConfigOf, relayConfigUrl, relayServiceWorkerUrl, serviceWorkerRegistrationError } from '../src/relayConfig.js';

const API = previewHeaders({ scriptType: 'text/javascript', workerScriptCache: 'no-cache' });
const SW = 'https://k.localhost/__bfwc/sw.js?mode=relay';
const q = (value: string) => encodeURIComponent(value);

describe('serviceWorkerCsp', () => {
  it('regression: allows the CDN origins it is given beside its own origin, nothing else', () => {
    expect(serviceWorkerCsp(['https://esm.sh', 'https://packages.example.com'])).toBe("default-src 'none'; connect-src 'self' https://esm.sh https://packages.example.com");
  });

  it('with no CDN it is the original policy', () => {
    expect(serviceWorkerCsp()).toBe("default-src 'none'; connect-src 'self'");
    expect(serviceWorkerCsp([])).toBe("default-src 'none'; connect-src 'self'");
  });

  it('drops anything that is not a well-formed source (a directive cannot be injected through it)', () => {
    expect(serviceWorkerCsp(["'unsafe-inline'", '*', 'https://a.test; script-src *', 'https://esm.sh/path', 'http://plain.test', 'https://esm.sh'])).toBe("default-src 'none'; connect-src 'self' https://esm.sh");
  });

  it('regression: lowercases, de-duplicates and caps through egressSources, not a filter of its own', () => {
    expect(serviceWorkerCsp(['HTTPS://ESM.SH', 'https://esm.sh'])).toBe("default-src 'none'; connect-src 'self' https://esm.sh");
    const many = Array.from({ length: MAX_EGRESS + 10 }, (_, i) => `https://h${i}.test`);
    expect(serviceWorkerCsp(many).split(' ').filter((part) => part.startsWith('https:'))).toHaveLength(MAX_EGRESS);
  });

  it('regression: a wildcard origin reaches the worker CSP as written', () => {
    expect(serviceWorkerCsp(['https://*.example.com'])).toBe("default-src 'none'; connect-src 'self' https://*.example.com");
  });
});

describe('serviceWorker headers', () => {
  it('regression: the worker script carries the CDN of its URL in its CSP', () => {
    expect(API.serviceWorker(['https://esm.sh'])['Content-Security-Policy']).toBe("default-src 'none'; connect-src 'self' https://esm.sh");
    expect(API.serviceWorker()['Content-Security-Policy']).toBe("default-src 'none'; connect-src 'self'");
  });

  it('regression: least privilege: the app\'s own egress (previewEgress) is never in the worker CSP', () => {
    const { cdn } = serviceWorkerConfigOf(`${SW}&egress=${q('https://esm.sh https://api.example.com')}&cdn=${q('https://esm.sh')}`);
    expect(serviceWorkerHeaders(cdn)['Content-Security-Policy']).toBe("default-src 'none'; connect-src 'self' https://esm.sh");
  });

  it('a URL naming a key twice carries nothing, so the worker is not widened by it', () => {
    const config = serviceWorkerConfigOf(`${SW}&egress=${q('https://a.test')}&egress=${q('https://b.test')}&cdn=${q('https://a.test')}`);
    expect(config).toEqual({ egress: [], cdn: [], clean: false });
    expect(serviceWorkerHeaders(config.cdn)['Content-Security-Policy']).toBe("default-src 'none'; connect-src 'self'");
  });
});

describe('serviceWorkerConfigOf (the one checked parser)', () => {
  it('regression: reads egress and cdn, lowercased and checked; cdn stays within egress', () => {
    const config = serviceWorkerConfigOf(`${SW}&egress=${q('HTTPS://ESM.sh https://*.example.com')}&cdn=${q('https://esm.sh')}`);
    expect(config).toEqual({ egress: ['https://esm.sh', 'https://*.example.com'], cdn: ['https://esm.sh'], clean: true });
  });

  it('is not clean when a source is malformed, a cdn origin is outside the egress, or the URL cannot be read', () => {
    expect(serviceWorkerConfigOf(`${SW}&egress=${q('* https://ok.test')}`)).toMatchObject({ egress: ['https://ok.test'], clean: false });
    expect(serviceWorkerConfigOf(`${SW}&egress=${q('https://ok.test')}&cdn=${q('https://other.test')}`)).toMatchObject({ cdn: [], clean: false });
    expect(serviceWorkerConfigOf('not a url')).toEqual({ egress: [], cdn: [], clean: false });
  });

  it('the worker (relayConfigOf) and a server read the same thing from one URL', () => {
    const href = `${SW}&egress=${q('https://esm.sh https://*.example.com')}&cdn=${q('https://esm.sh https://not-in-egress.test')}`;
    const worker = relayConfigOf(href);
    const server = serviceWorkerConfigOf(href);
    expect(worker.egress).toEqual(server.egress);
    expect(worker.cdn).toEqual(['https://esm.sh']);
    expect(server.cdn).toEqual(['https://esm.sh']);
  });

  it('exports the checks it is built from', () => {
    expect(isEgressSource('https://esm.sh')).toBe(true);
    expect(isEgressSource('https://esm.sh/path')).toBe(false);
    expect(repeatsAKey(new URLSearchParams('a=1&a=2'))).toBe(true);
  });
});

describe('relay URLs carry the package CDN apart from the rest of the egress', () => {
  it('regression: cdn travels relay URL to worker URL, within the egress', () => {
    const relay = relayConfigUrl('https://127.0.0.1:4000/__bfwc/relay.html', { egress: ['https://esm.sh', 'https://api.example.com'], cdn: ['https://esm.sh'] });
    const worker = relayConfigOf(relayServiceWorkerUrl(relay));
    expect(worker.egress).toEqual(['https://esm.sh', 'https://api.example.com']);
    expect(worker.cdn).toEqual(['https://esm.sh']);
    expect(relayConfigOf(relayConfigUrl('https://127.0.0.1:4000/__bfwc/relay.html', { egress: ['https://api.example.com'], cdn: ['https://esm.sh'] })).cdn).toBeUndefined();
  });

  it('regression: the registration error names the cdn the URL carried', () => {
    const relay = relayConfigUrl('https://127.0.0.1:4000/__bfwc/relay.html', { egress: ['https://esm.sh'], cdn: ['https://esm.sh'] });
    expect(serviceWorkerRegistrationError(relayServiceWorkerUrl(relay), new Error('boom')).message).toContain('cdn: https://esm.sh');
  });
});
