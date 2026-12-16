/**
 * The launcher labels that show a byte size receive it formatted by core's `formatBytes` (unit included): no label key
 * or `{param}` says megabytes, and no label spells a unit of its own.
 */
import { describe, expect, it } from 'vitest';
import { formatBytes } from '@seanhogg/builderforce-webcontainers-core';
import { DEFAULT_LAUNCHER_LABELS as labels, formatLabel, resolveLabels } from '../../src/launcher/labels.js';

const MB = 1024 * 1024;

describe('size labels', () => {
  // regression: one byte format (2026-12-16). `factMegabytes` became `factSize`; `{mb}` became `{size}`; `{maxMegabytes}` became `{maxSize}`.
  it('regression: no label key or placeholder says megabytes', () => {
    for (const [key, text] of Object.entries(labels)) {
      expect(key).not.toMatch(/megabyte/i);
      expect(text).not.toMatch(/\{mb\}|\{maxMegabytes\}/);
    }
    expect('factMegabytes' in labels).toBe(false);
  });

  it('regression: the size labels take formatted sizes and spell no unit themselves', () => {
    expect(formatLabel(labels.factSize, { done: formatBytes(27 * MB), total: formatBytes(60 * MB) })).toBe('27.0 MB of 60.0 MB');
    expect(formatLabel(labels.filesReadSummary, { files: '3', size: formatBytes(512) })).toBe('3 files · 512 B read');
    expect(formatLabel(labels.launchLogPlan, { files: '2', size: formatBytes(12_698), folders: '1' })).toBe('plan: 2 files, 12.4 KB in 1 folders');
    expect(formatLabel(labels.launchLogRead, { pct: 10, done: '1', total: '2', size: formatBytes(MB), folder: 'api/' })).toBe('read 10% · 1 / 2 files · 1.0 MB · now api/');
    expect(formatLabel(labels.projectCapped, { count: 5, maxFiles: '20000', maxSize: formatBytes(200 * MB) })).toContain('limit of 20000 files or 200.0 MB.');
    for (const key of ['factSize', 'filesReadSummary', 'launchLogPlan', 'launchLogRead', 'projectCapped'] as const) expect(labels[key]).not.toMatch(/\b(?:B|KB|MB|GB)\b/);
  });

  it('a host override of factSize replaces the default', () => {
    expect(resolveLabels({ factSize: '{done} sur {total}' }).factSize).toBe('{done} sur {total}');
  });
});
