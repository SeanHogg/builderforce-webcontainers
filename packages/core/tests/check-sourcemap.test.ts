import { describe, expect, it } from 'vitest';
import { createLocator, decodeMappings } from '../src/check/sourceMap.js';

describe('decodeMappings', () => {
  it('decodes relative segments, and restarts the generated column on each line', () => {
    expect(decodeMappings('AAAA,CAAC;CAAC')).toEqual([
      [
        { generatedColumn: 0, line: 0, column: 0 },
        { generatedColumn: 1, line: 0, column: 1 },
      ],
      [{ generatedColumn: 1, line: 0, column: 2 }],
    ]);
  });

  it('decodes multi-digit and negative values, and leaves empty lines empty', () => {
    expect(decodeMappings('gBAAA')).toEqual([[{ generatedColumn: 16, line: 0, column: 0 }]]);
    expect(decodeMappings(';;AACE;AAEF')).toEqual([
      [],
      [],
      [{ generatedColumn: 0, line: 1, column: 2 }],
      [{ generatedColumn: 0, line: 3, column: 0 }],
    ]);
  });

  it('skips segments with no source', () => {
    expect(decodeMappings('A,AAAA')).toEqual([[{ generatedColumn: 0, line: 0, column: 0 }]]);
  });

  it('rejects a character that is not base64', () => {
    expect(() => decodeMappings('A?AA')).toThrow(/Invalid source map/);
  });
});

describe('createLocator', () => {
  const generated = 'ignored\nconst bad = 1;\n';
  // generated line 2 (index 1) maps to original line index 4, column index 5.
  const locate = createLocator(generated, ';AAIK');

  it('adds the distance from the nearest segment on the line', () => {
    // segment: original line 5, column 6 (1-based); `bad` is 6 columns in.
    expect(locate(generated.indexOf('bad'))).toEqual({ line: 5, column: 12 });
  });

  it('is undefined on a line with no segment', () => {
    expect(locate(2)).toBeUndefined();
  });
});
