/**
 * THE byte-count formatter of this runtime. Every byte size it shows (the launcher page, its log lines, its
 * diagnostics, error messages, the build and benchmark scripts) renders through this module, with one rule and no
 * per-caller options. Self-contained (no imports), so a Node build script can import this file directly.
 *
 * The rule: 1024 steps through B, KB, MB, GB and TB. Whole bytes below a kilobyte, one decimal from KB up, a space
 * between number and unit (`0 B`, `512 B`, `12.4 KB`, `3.0 MB`, `1.5 GB`). A value that would show as 1024 of a unit
 * reads as the next unit (`1023.6 B` is `1.0 KB`, never `1024 B`). A size that is not a positive finite number (0,
 * negative, NaN, Infinity) reads `0 B`.
 *
 * `byteSize` is the same rule split into its number and its unit, for a localized surface that words the unit itself.
 * `formatBytes` is that pair joined with a space.
 */

export type ByteSizeUnit = 'B' | 'KB' | 'MB' | 'GB' | 'TB';

/** The units, smallest first, each 1024 of the one before. */
export const BYTE_SIZE_UNITS: readonly ByteSizeUnit[] = Object.freeze(['B', 'KB', 'MB', 'GB', 'TB']);

/** A size as the rule shows it: `value` is the number as text (`'812'`, `'12.4'`), `unit` its unit. */
export interface ByteSize {
  value: string;
  unit: ByteSizeUnit;
}

const shown = (value: number, unit: number): string => (unit > 0 ? value.toFixed(1) : String(Math.round(value)));

export function byteSize(bytes: number): ByteSize {
  let unit = 0;
  let value = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  // Step up while the value, as it would be shown, reaches 1024.
  while (unit < BYTE_SIZE_UNITS.length - 1 && Number(shown(value, unit)) >= 1024) {
    value /= 1024;
    unit += 1;
  }
  return { value: shown(value, unit), unit: BYTE_SIZE_UNITS[unit]! };
}

export function formatBytes(bytes: number): string {
  const { value, unit } = byteSize(bytes);
  return `${value} ${unit}`;
}
