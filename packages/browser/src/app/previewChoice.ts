/**
 * Which service an application's preview shows: the ONE preference rule, pure and DOM-free, so the launcher page and every
 * host that frames a preview (`@seanhogg/builderforce-webcontainers/app`) choose the same website.
 */

/** A service as the preview chooses among them. */
export interface PreviewCandidate {
  id: string;
  role?: string;
  url?: string;
  /** The manifest's `"preview": true` (`ServiceSnapshot.preview`). */
  preview?: boolean;
}

/**
 * The service the preview frame shows by default: the one marked `preview: true`, else the first `frontend` with a URL
 * (the website), else the first service with one, in manifest order. The user's choice during a launch is not decided
 * here and is never remembered (`launcher/page/previewTarget.ts`).
 */
export function primaryServiceOf<T extends PreviewCandidate>(services: readonly T[]): T | undefined {
  const withUrl = services.filter((service) => service.url);
  return preferredSiteOf(withUrl) ?? withUrl[0];
}

/**
 * The ONE preference rule for which service is the website, in manifest order: the one marked `preview: true`, else the
 * first `frontend` or `site`. Both `primaryServiceOf` (among the ones with a URL) and `intendedPreviewOf` (among all) use it.
 */
export function preferredSiteOf<T extends Pick<PreviewCandidate, 'role' | 'preview'>>(services: readonly T[]): T | undefined {
  return services.find((service) => service.preview) ?? services.find(isPreferredSite);
}

/**
 * The service the manifest means the preview to show, in manifest order: the one marked `preview: true`, else the first
 * `frontend` or `site`, else none. It looks at every service, serving or not (a database never), so a backend that serves
 * first cannot take the place of a site that is still compiling.
 */
export function intendedPreviewOf<T extends Pick<PreviewCandidate, 'role' | 'preview'> & { type: string }>(services: readonly T[]): T | undefined {
  return preferredSiteOf(services.filter((service) => service.type !== 'database'));
}

/**
 * Whether `service` is a website by declaration: marked `preview: true`, or a `frontend` or `site`. The ONE predicate:
 * `preferredSiteOf` picks among such services, and the launcher's site switcher lists them.
 */
export function isPreferredSite(service: Pick<PreviewCandidate, 'role' | 'preview'>): boolean {
  return service.preview === true || service.role === 'frontend' || service.role === 'site';
}

/**
 * The default preview: the intended site once `isReady` says it serves, else nothing yet (the caller keeps waiting: a backend that
 * serves first must not take the place of a site still compiling). With no intended site, the primary service among the ready ones.
 * `isReady` is the host's: the launcher asks for a running service with a preview URL, the Studio for an exposed one with a URL.
 */
export function defaultPreviewOf<T extends Pick<PreviewCandidate, 'id' | 'role' | 'preview' | 'url'> & { type: string }>(
  services: readonly T[],
  isReady: (service: T) => boolean,
): T | undefined {
  const intended = intendedPreviewOf(services);
  if (intended) return isReady(intended) ? intended : undefined;
  return primaryServiceOf(services.filter(isReady));
}
