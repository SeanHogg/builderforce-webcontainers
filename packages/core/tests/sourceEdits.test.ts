/** One-pass edit application (sourceEdits.ts), shared by the ESM loader and the Angular compiler's passes. */
import { describe, expect, it } from 'vitest';
import { applyEdits } from '../src/sourceEdits.js';

describe('applyEdits', () => {
  it('applies replacements, removals and insertions given in any order', () => {
    expect(applyEdits('let a = b + c;', [{ start: 12, end: 13, text: 'C' }, { start: 0, end: 4, text: '' }, { start: 8, end: 9, text: 'B' }])).toBe('a = B + C;');
  });

  it('returns the source unchanged without edits', () => {
    expect(applyEdits('same', [])).toBe('same');
  });

  it('keeps insertions at one offset in listed order, before a replacement starting there', () => {
    expect(applyEdits('abc', [{ start: 1, end: 2, text: 'B' }, { start: 1, end: 1, text: '1' }, { start: 1, end: 1, text: '2' }])).toBe('a12Bc');
  });

  it('edits the very start and end', () => {
    expect(applyEdits('mid', [{ start: 3, end: 3, text: '>' }, { start: 0, end: 0, text: '<' }])).toBe('<mid>');
  });

  it('refuses overlapping edits', () => {
    expect(() => applyEdits('abcdef', [{ start: 1, end: 4, text: 'x' }, { start: 2, end: 5, text: 'y' }])).toThrow(/Overlapping source edits at 2/);
  });
});
