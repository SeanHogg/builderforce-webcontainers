/**
 * Applying text edits to a source in one pass. Rewriters (the ESM-to-CommonJS loader, the Angular compiler's passes) collect
 * edits and apply them here: splicing them into the string one at a time copies the whole source per edit, which on a
 * bundle of megabytes with tens of thousands of rewritten references runs for hours (the api Worker's 21 MB bundle).
 */

/** Replace `[start, end)` of the source with `text` (an insertion when `start === end`). */
export interface Edit {
  start: number;
  end: number;
  text: string;
}

/**
 * Apply non-overlapping edits (any order) to `source`, in time linear in the source and the edits. Insertions at the same
 * offset land in the order they are listed, before a replacement starting there. Throws on overlapping edits: no order of
 * applying them is right.
 */
export function applyEdits(source: string, edits: readonly Edit[]): string {
  if (edits.length === 0) return source;
  const ordered = edits.map((edit, index) => ({ edit, index })).sort((a, b) => a.edit.start - b.edit.start || a.edit.end - b.edit.end || a.index - b.index);
  const parts: string[] = [];
  let cursor = 0;
  for (const { edit } of ordered) {
    if (edit.start < cursor) throw new Error(`Overlapping source edits at ${edit.start} (the previous edit ends at ${cursor}).`);
    parts.push(source.slice(cursor, edit.start), edit.text);
    cursor = edit.end;
  }
  parts.push(source.slice(cursor));
  return parts.join('');
}
