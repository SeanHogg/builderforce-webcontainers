/**
 * Source Map v3 `mappings`, decoded just far enough to answer "where in the file
 * the user wrote does this generated offset come from?". svelte2tsx emits a
 * `hires` map (a segment per token), so a diagnostic's start resolves to the
 * nearest segment on its line plus the distance from it.
 */
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** One mapped segment: generated column, then the original line and column (all 0-based). */
interface Segment {
  generatedColumn: number;
  line: number;
  column: number;
}

/** One array of segments per generated line. Segments without a source (one field) are skipped. */
export function decodeMappings(mappings: string): Segment[][] {
  const lines: Segment[][] = [];
  let line: Segment[] = [];
  let sourceLine = 0;
  let sourceColumn = 0;
  let generatedColumn = 0;
  let fields: number[] = [];
  let value = 0;
  let shift = 0;

  const endSegment = () => {
    if (fields.length >= 4) {
      generatedColumn += fields[0]!;
      sourceLine += fields[2]!;
      sourceColumn += fields[3]!;
      line.push({ generatedColumn, line: sourceLine, column: sourceColumn });
    } else if (fields.length >= 1) generatedColumn += fields[0]!;
    fields = [];
  };

  for (const ch of mappings) {
    if (ch === ',' || ch === ';') {
      endSegment();
      if (ch === ';') {
        lines.push(line);
        line = [];
        generatedColumn = 0;
      }
      continue;
    }
    const digit = BASE64.indexOf(ch);
    if (digit < 0) throw new Error(`Invalid source map mappings character '${ch}'.`);
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
      continue;
    }
    fields.push(value & 1 ? -(value >> 1) : value >> 1);
    value = 0;
    shift = 0;
  }
  endSegment();
  lines.push(line);
  return lines;
}

export interface OriginalPosition {
  /** 1-based, like an editor's gutter. */
  line: number;
  column: number;
}

/** A locator from a generated offset to the original line and column; undefined where nothing maps. */
export function createLocator(generated: string, mappings: string): (offset: number) => OriginalPosition | undefined {
  const lines = decodeMappings(mappings);
  return (offset) => {
    let line = 0;
    let lineStart = 0;
    for (let i = 0; i < offset && i < generated.length; i++) {
      if (generated.charCodeAt(i) === 10) {
        line++;
        lineStart = i + 1;
      }
    }
    const column = offset - lineStart;
    let best: Segment | undefined;
    for (const segment of lines[line] ?? []) {
      if (segment.generatedColumn > column) break;
      best = segment;
    }
    if (!best) return undefined;
    return { line: best.line + 1, column: best.column + (column - best.generatedColumn) + 1 };
  };
}
