/**
 * JSONC (comments, trailing commas) parsed, the ONE reading of a tsconfig-style file: the Workers bundler
 * (`runtimes/workers/bundleWorker.ts`) and the linked-package readers (`shared/localLinks.ts`) share it.
 * A `//` or `/*` inside a string is left alone. Throws like `JSON.parse` when the text is not JSON after stripping.
 */
export function jsonc(source: string): unknown {
  const stripped = source.replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match) => (match.startsWith('"') ? match : ''));
  return JSON.parse(stripped.replace(/,(\s*[}\]])/g, '$1'));
}
