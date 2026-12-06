/**
 * The website the preview shows by default (`primaryServiceOf`, `defaultPreviewOf`): the service marked `"preview": true`
 * when it is previewable, else the first frontend, else the first service serving a page, in manifest order. Nothing
 * about the choice is stored, so every launch starts here.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { primaryServiceOf } from '../../src/launcher/page/launchPlan.js';
import { createPreviewSelection, defaultPreviewOf, intendedPreviewOf, resolvePreviewTarget, type PreviewableService } from '../../src/launcher/page/previewTarget.js';

const site = (id: string, extra: Partial<PreviewableService> = {}): PreviewableService => ({ id, type: 'application', role: 'frontend', state: 'running', port: 3000, url: `https://${id}.example/`, ...extra });

describe('the default preview', () => {
  it('regression: preview:true wins over manifest order and over a frontend that comes first', () => {
    const services = [site('web'), site('docs'), site('admin', { preview: true })];
    expect(defaultPreviewOf(services)?.id).toBe('admin');
    expect(primaryServiceOf(services)?.id).toBe('admin');
    expect(resolvePreviewTarget(services).target?.id).toBe('admin');
  });

  it('regression: with none set, the first previewable service in manifest order wins among websites', () => {
    expect(defaultPreviewOf([site('docs'), site('web'), site('admin')])?.id).toBe('docs');
    expect(defaultPreviewOf([site('zeta'), site('alpha')])?.id).toBe('zeta');
  });

  it('with none set a frontend still comes before a backend that serves a page (a website, not an API), else the first service with a page', () => {
    const api = site('api', { role: 'backend', port: 8000 });
    expect(defaultPreviewOf([api, site('web')])?.id).toBe('web');
    expect(defaultPreviewOf([api, site('worker', { role: 'backend' })])?.id).toBe('api');
  });

  it('a marked service that is not previewable now (stopped, or no URL yet) is still the intended one: no default until it serves', () => {
    expect(defaultPreviewOf([site('web'), site('docs', { preview: true, state: 'stopped' })])).toBeUndefined();
    expect(defaultPreviewOf([site('docs', { preview: true, url: undefined }), site('web')])).toBeUndefined();
  });

  it('a marked backend is the default even with a frontend before it', () => {
    expect(defaultPreviewOf([site('web'), site('console', { role: 'backend', preview: true })])?.id).toBe('console');
  });

  it('regression: a backend that serves first does not become the default preview while the frontend is starting', () => {
    const documents = site('documents', { role: 'backend', port: 8788 });
    const web = site('web', { state: 'starting', url: undefined });
    expect(defaultPreviewOf([documents, web])).toBeUndefined();
    expect(resolvePreviewTarget([documents, web]).target).toBeUndefined();
    expect(intendedPreviewOf([documents, web])?.id).toBe('web');
  });

  it('regression: the default preview is the frontend once it is running', () => {
    const documents = site('documents', { role: 'backend', port: 8788 });
    expect(defaultPreviewOf([documents, site('web')])?.id).toBe('web');
    expect(resolvePreviewTarget([documents, site('web')]).target?.id).toBe('web');
  });

  it('regression: with no frontend or preview service, the first running service is the default', () => {
    const starting = site('documents', { role: 'backend', state: 'starting', url: undefined });
    const api = site('api', { role: 'backend', port: 8787 });
    expect(intendedPreviewOf([starting, api])).toBeUndefined();
    expect(defaultPreviewOf([starting, api])?.id).toBe('api');
  });

  it('the intended site is never a database, and an explicit choice may still be a starting service with a URL', () => {
    const db = site('db', { type: 'database', role: 'frontend', preview: true });
    expect(intendedPreviewOf([db])).toBeUndefined();
    const starting = site('web', { state: 'starting' });
    expect(resolvePreviewTarget([starting, site('api', { role: 'backend' })], 'web').target?.id).toBe('web');
  });

  it('regression: a choice made during a launch is kept in memory only: a fresh selection starts on the default', () => {
    const services = [site('web'), site('docs'), site('admin', { preview: true })];
    const first = createPreviewSelection();
    first.select('docs');
    expect(first.resolve(services).target?.id).toBe('docs');
    expect(createPreviewSelection().resolve(services).target?.id).toBe('admin');
  });

  it('regression: nothing in the preview choice is written to browser storage', () => {
    const page = fileURLToPath(new URL('../../src/launcher/page/', import.meta.url));
    for (const file of ['previewTarget.ts', 'launchPlan.ts']) {
      expect(readFileSync(join(page, file), 'utf8'), file).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/);
    }
  });
});
