/** The preview-choice rule (`app/previewChoice.ts`), exported from the `/app` entry for hosts that frame a preview. */
import { describe, expect, it } from 'vitest';
import { defaultPreviewOf, intendedPreviewOf, isPreferredSite, preferredSiteOf, primaryServiceOf } from '../src/app/previewChoice.js';
import * as appEntry from '../src/app.js';

describe('preferredSiteOf', () => {
  it('prefers the service marked preview, then the first frontend or site', () => {
    expect(preferredSiteOf([{ role: 'frontend' }, { preview: true, role: 'backend' }])).toEqual({ preview: true, role: 'backend' });
    expect(preferredSiteOf([{ role: 'backend' }, { role: 'site' }, { role: 'frontend' }])).toEqual({ role: 'site' });
    expect(preferredSiteOf([{ role: 'backend' }])).toBeUndefined();
  });
});

describe('primaryServiceOf', () => {
  it('prefers the website over an earlier API, and falls back to the first with a URL', () => {
    expect(primaryServiceOf([{ id: 'api', url: 'a' }, { id: 'web', role: 'frontend', url: 'w' }])?.id).toBe('web');
    expect(primaryServiceOf([{ id: 'api' }, { id: 'worker', url: 'k' }])?.id).toBe('worker');
    expect(primaryServiceOf([{ id: 'api' }])).toBeUndefined();
  });
});

describe('intendedPreviewOf', () => {
  it('looks at every non-database service, serving or not', () => {
    const web = { id: 'web', type: 'application', role: 'frontend' };
    expect(intendedPreviewOf([{ id: 'api', type: 'application', role: 'backend', url: 'a' }, web])).toBe(web);
    expect(intendedPreviewOf([{ id: 'db', type: 'database', role: 'frontend' }])).toBeUndefined();
  });
});

describe('the /app entry', () => {
  it('regression: exports the one preference rule so hosts do not re-implement it', () => {
    expect(appEntry.preferredSiteOf).toBe(preferredSiteOf);
    expect(appEntry.primaryServiceOf).toBe(primaryServiceOf);
    expect(appEntry.intendedPreviewOf).toBe(intendedPreviewOf);
  });
});

describe('isPreferredSite', () => {
  it('is a preview-marked service, a frontend or a site', () => {
    expect(isPreferredSite({ preview: true })).toBe(true);
    expect(isPreferredSite({ role: 'frontend' })).toBe(true);
    expect(isPreferredSite({ role: 'site' })).toBe(true);
    expect(isPreferredSite({ role: 'backend' })).toBe(false);
  });
});

describe('defaultPreviewOf', () => {
  type Candidate = { id: string; type: string; role?: string; url?: string };
  const api: Candidate = { id: 'api', type: 'application', role: 'backend', url: 'a' };
  const web: Candidate = { id: 'web', type: 'application', role: 'frontend', url: 'w' };
  const ready = (service: Candidate) => !!service.url;

  it('regression: waits for the intended site instead of falling back to a backend that serves first', () => {
    expect(defaultPreviewOf([api, { ...web, url: undefined }], ready)).toBeUndefined();
    expect(defaultPreviewOf([api, web], ready)).toBe(web);
  });

  it('with no site intended, the first ready service', () => {
    expect(defaultPreviewOf<Candidate>([{ id: 'q', type: 'application' }, api], ready)).toBe(api);
  });
});
