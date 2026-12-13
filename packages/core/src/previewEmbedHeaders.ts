/**
 * The header pair that lets a cross-origin-isolated host (one served with
 * `Cross-Origin-Embedder-Policy`) frame a preview document: an isolated page refuses a
 * nested document that does not carry COEP itself, and a cross-origin one also needs CORP
 * `cross-origin`. The ONE spelling: the dev server (its HTML), the preview service worker
 * (every response, virtual Node/Python servers included) and the servers' header profiles
 * read it from here. Lowercase keys, as the runtime writes headers.
 *
 * `credentialless` is harmless when the host is not isolated: cross-origin images still
 * load, just without cookies.
 */
export const PREVIEW_EMBED_HEADERS = {
  'cross-origin-embedder-policy': 'credentialless',
  'cross-origin-resource-policy': 'cross-origin',
} as const;
