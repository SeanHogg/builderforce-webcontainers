/**
 * The static fallback: a project with NO manifest is served as a plain static site on an
 * origin of its own (`<key>.localhost`), with `index.html` (or the start page) at `/`. The
 * launcher page shows it in its preview frame instead of refusing the launch.
 *
 * It serves a project's files to a browser, so it is narrow:
 * - GET/HEAD only, and only for the user's own navigations and the page's own sub-requests
 *   (`Sec-Fetch-Site` same-origin / same-site / none, or a document/frame navigation — framing is
 *   limited to the host page by the preview document headers); another site's script, image or
 *   fetch gets 403;
 * - never a dotfile or dot-directory (`.env`, `.git`, `.builderforce`), never an excluded
 *   directory (`node_modules`, …), and never a file that resolves outside the project (symlinks
 *   included, checked again after the read — `containedFile`/`readContained`).
 */
import { createHash } from 'node:crypto';
import { extname, join } from 'node:path';
import { mimeFor } from '@seanhogg/builderforce-webcontainers-core';
import { containedFile, readContained } from '../../shared/containedFile.js';
import { PROJECT_LIMITS } from '../protocol.js';
import { isExcludedPath } from './projectFiles.js';

/** The static site's origin key (32 hex): derived from the project id, never equal to an application's `previewOriginKey`. */
export function staticSiteKey(projectId: string): string {
  return createHash('sha256').update(`bfwc-static\u0000${projectId}`).digest('hex').slice(0, 32);
}

export interface StaticSite {
  readonly key: string;
  /** Answer `pathname` (decoded by the caller or not: this decodes it); `fetch` carries the request's Fetch Metadata. */
  read(pathname: string, fetch: FetchMetadata): Promise<StaticAnswer>;
}

export interface FetchMetadata {
  site: string | undefined;
  dest: string | undefined;
}

export type StaticAnswer = { status: 200; body: Uint8Array; contentType: string } | { status: 403 | 404 };

const NAVIGATIONS = new Set(['document', 'iframe', 'frame']);

/** Whether the request is the user's or the page's own, not another site's subresource load. */
export function staticCallerAllowed({ site, dest }: FetchMetadata): boolean {
  if (site === 'same-origin' || site === 'same-site' || site === 'none') return true;
  return dest !== undefined && NAVIGATIONS.has(dest);
}

/** The project-relative file for a URL path, or null when no served file can have that name. */
export function staticFileFor(pathname: string, excluded: ReadonlySet<string>, startPage: string | undefined): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  // The site's root answers the start page; a path ending in `/` answers that directory's index.html.
  const isRoot = decoded === '' || decoded === '/';
  const segments = isRoot ? [startPage ? startPage.slice(1) : 'index.html'] : decoded.split('/').filter((segment, index, all) => segment !== '' || index === all.length - 1);
  if (segments.some((segment) => segment === '..' || segment === '.' || segment.startsWith('.'))) return null;
  if (segments[segments.length - 1] === '') segments[segments.length - 1] = 'index.html';
  const path = segments.join('/');
  return isExcludedPath(path, excluded) ? null : path;
}

export function createStaticSite(root: string, projectId: string, excluded: ReadonlySet<string>, startPage?: () => string | undefined): StaticSite {
  return {
    key: staticSiteKey(projectId),
    async read(pathname, fetch) {
      if (!staticCallerAllowed(fetch)) return { status: 403 };
      const relative = staticFileFor(pathname, excluded, startPage?.());
      if (relative === null) return { status: 404 };
      let absolute = join(root, ...relative.split('/'));
      let file = await containedFile(root, absolute);
      // A directory path (`/docs/`, `/docs`) answers its `index.html`.
      if (file === 'directory') {
        absolute = join(absolute, 'index.html');
        file = await containedFile(root, absolute);
      }
      if (file === 'outside') return { status: 403 };
      if (file === null || file === 'directory') return { status: 404 };
      if (file.size > PROJECT_LIMITS.maxTotalBytes) return { status: 404 };
      const body = await readContained(root, absolute, file, PROJECT_LIMITS.maxTotalBytes);
      return body ? { status: 200, body, contentType: mimeFor(extname(absolute).toLowerCase()) } : { status: 404 };
    },
  };
}
