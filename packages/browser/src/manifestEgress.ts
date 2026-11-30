/**
 * A manifest's `egress[]` read against the ONE egress-source rule of the preview CSP
 * (`previewCsp.ts`: `isEgressSource`, `MAX_EGRESS`): what a project may ask previews to
 * reach beyond their own origin and the package CDN's. Anything that rule refuses is left
 * out and reported, never widened; on top of it a wildcard must name a domain
 * (`https://*.example.com`), never a bare suffix (`https://*.com`) or `*`.
 * Pure: shared by the launcher server (which hands the accepted list to the page) and tests.
 */
import type { ManifestIssue } from '@seanhogg/builderforce-webcontainers-core/manifest';
import { MAX_EGRESS, isEgressSource } from './previewCsp.js';

/** Why `entry` may not be declared as egress, or null when it may. */
export function egressRefusal(entry: unknown): string | null {
  if (typeof entry !== 'string') return 'Expected a string.';
  if (!isEgressSource(entry)) return 'An egress entry is an https or wss origin without a path, like "https://api.example.com".';
  const host = entry.replace(/^[a-z]+:\/\//i, '').replace(/:\d+$/, '');
  if (host.startsWith('*.') && host.slice(2).split('.').length < 2) return 'A wildcard must name a domain ("https://*.example.com"), not a whole suffix.';
  return null;
}

export interface ManifestEgress {
  /** The entries that may be used, lowercased and deduplicated, at most {@link MAX_EGRESS}. */
  accepted: string[];
  issues: ManifestIssue[];
}

export function validateManifestEgress(entries: readonly unknown[] | undefined): ManifestEgress {
  const accepted = new Set<string>();
  const issues: ManifestIssue[] = [];
  (entries ?? []).forEach((entry, index) => {
    const path = `egress.${index}`;
    const refusal = egressRefusal(entry);
    if (refusal !== null) {
      issues.push({ code: 'invalid-value', severity: 'error', path, value: String(entry), detail: refusal });
    } else if (accepted.size >= MAX_EGRESS && !accepted.has((entry as string).toLowerCase())) {
      issues.push({ code: 'invalid-value', severity: 'warning', path, value: String(entry), detail: `Only the first ${MAX_EGRESS} egress origins are used.` });
    } else {
      accepted.add((entry as string).toLowerCase());
    }
  });
  return { accepted: [...accepted], issues };
}
