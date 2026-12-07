/**
 * `frame-ancestors` for the preview origins: the host page's own origin, plus
 * the integrator's embedding origins (a VS Code webview, a hosting site).
 * Only exact origins (`isFrameAncestorSource`, the ONE validator the runtime's
 * relay config shares): https, loopback http or `vscode-webview`; no wildcard,
 * no path.
 */
import { isFrameAncestorSource } from '../../previewCsp.js';

/** `extra` de-duplicated; throws on an entry that is not an https, loopback http or vscode-webview origin (checked before the launcher listens). */
export function validateFrameAncestors(extra: readonly string[] = []): string[] {
  for (const value of extra) {
    if (!isFrameAncestorSource(value)) throw new Error(`frameAncestors: "${value}" is not an https, loopback http or vscode-webview origin.`);
  }
  return [...new Set(extra)];
}

/** `pageOrigin` first, then each validated `extra` once. */
export function resolveFrameAncestors(pageOrigin: string, extra: readonly string[] = []): string[] {
  return [pageOrigin, ...validateFrameAncestors(extra).filter((value) => value !== pageOrigin)];
}
