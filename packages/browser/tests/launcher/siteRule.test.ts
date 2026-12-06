/** `isSite`: what the website switcher lists. */
import { describe, expect, it } from 'vitest';
import { isSite, type PreviewableService } from '../../src/launcher/page/previewTarget.js';

const svc = (extra: Partial<PreviewableService> = {}): PreviewableService => ({ id: 's', type: 'application', role: 'frontend', state: 'running', port: 3000, url: 'https://s.example/', ...extra });

describe('isSite', () => {
  it('regression: a frontend that serves a page is a site; a frontend on its way is too', () => {
    expect(isSite(svc())).toBe(true);
    expect(isSite(svc({ state: 'preparing', url: undefined }))).toBe(true);
  });
  it('regression: an API worker on a port is not a site, unless it is marked preview or role site', () => {
    expect(isSite(svc({ role: 'backend' }))).toBe(false);
    expect(isSite(svc({ role: 'backend', preview: true }))).toBe(true);
    expect(isSite(svc({ role: 'site' }))).toBe(true);
  });
  it('regression: stopped or failed for good is not a site; a crash that will restart still is', () => {
    expect(isSite(svc({ state: 'failed', error: { willRestart: false } }))).toBe(false);
    expect(isSite(svc({ state: 'stopped' }))).toBe(false);
    expect(isSite(svc({ state: 'failed', url: undefined, error: { willRestart: true } }))).toBe(true);
  });
  it('a database and a port-less service are never sites', () => {
    expect(isSite(svc({ type: 'database' }))).toBe(false);
    expect(isSite(svc({ port: undefined, state: 'preparing', url: undefined }))).toBe(false);
  });
});
