/** THE byte-count formatter: one rule (1024 steps, whole bytes, one decimal from KB up), and every size that is not a real one. */
import { describe, expect, it } from 'vitest';
import { BYTE_SIZE_UNITS, byteSize, formatBytes } from '../src/formatBytes.js';
import * as core from '../src/index.js';

describe('formatBytes', () => {
  it('keeps whole bytes below a kilobyte and one decimal from KB on', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(12_698)).toBe('12.4 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
    expect(formatBytes(2 * 1024 ** 3)).toBe('2.0 GB');
    expect(formatBytes(1.5 * 1024 ** 4)).toBe('1.5 TB');
  });

  it('rounds a fractional byte count to a whole byte', () => {
    expect(formatBytes(511.6)).toBe('512 B');
  });

  it('stops at terabytes', () => {
    expect(formatBytes(2048 * 1024 ** 4)).toBe('2048.0 TB');
  });

  it('reads every size that is not a positive finite number as 0 B', () => {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) expect(formatBytes(bad)).toBe('0 B');
  });

  it('steps up a unit when the shown value rounds to 1024', () => {
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1023.6)).toBe('1.0 KB');
    expect(formatBytes(1024 * 1024 - 1)).toBe('1.0 MB');
    expect(formatBytes(1024 ** 3 - 1)).toBe('1.0 GB');
    expect(formatBytes(1023.9 * 1024)).toBe('1023.9 KB');
  });

  it('takes only the size: one rule, no options', () => {
    expect(formatBytes.length).toBe(1);
  });
});

describe('byteSize', () => {
  it('splits the size into its value and unit', () => {
    expect(byteSize(812)).toEqual({ value: '812', unit: 'B' });
    expect(byteSize(2048)).toEqual({ value: '2.0', unit: 'KB' });
    expect(byteSize(12_698)).toEqual({ value: '12.4', unit: 'KB' });
    expect(byteSize(3 * 1024 * 1024)).toEqual({ value: '3.0', unit: 'MB' });
    expect(byteSize(1024 * 1024 - 1)).toEqual({ value: '1.0', unit: 'MB' });
    expect(byteSize(-1)).toEqual({ value: '0', unit: 'B' });
  });

  it('is exactly what formatBytes joins with a space', () => {
    for (const n of [0, 300, 2048, 12_698, 3 * 1024 * 1024, 1.5 * 1024 ** 3, 2 * 1024 ** 4]) {
      const { value, unit } = byteSize(n);
      expect(formatBytes(n)).toBe(`${value} ${unit}`);
    }
  });

  it('names the units smallest first', () => {
    expect(BYTE_SIZE_UNITS).toEqual(['B', 'KB', 'MB', 'GB', 'TB']);
  });

  it('is exported from the core package root', () => {
    expect(core.formatBytes).toBe(formatBytes);
    expect(core.byteSize).toBe(byteSize);
  });
});
