/** The merged log view's filter: reachable from the browser `./app` entry, and its labels have English defaults. */
import { describe, expect, it } from 'vitest';
import { filterLogLines, logFilterFacets } from '../../src/app.js';
import { DEFAULT_LAUNCHER_LABELS, resolveLabels } from '../../src/launcher/labels.js';

describe('log filter wiring', () => {
  it('regression: the browser ./app entry re-exports core\'s log filter', () => {
    const lines = [
      { serviceId: 'web', source: 'output', text: 'Hello' },
      { serviceId: 'api', source: 'runtime', text: 'up' },
    ];
    expect(filterLogLines(lines, { service: 'web', text: 'hel' })).toEqual([lines[0]]);
    expect(logFilterFacets(lines).services).toEqual(['web', 'api']);
  });

  it('regression: every log filter label has an English default and can be overridden', () => {
    for (const key of ['logsAllSources', 'logsSourceOutput', 'logsSourceRuntime', 'logsSourceLabel', 'logsServiceLabel', 'logsSearch', 'logsNoMatch'] as const) {
      expect(DEFAULT_LAUNCHER_LABELS[key].length).toBeGreaterThan(0);
    }
    expect(resolveLabels({ logsSearch: 'Suchen' }).logsSearch).toBe('Suchen');
  });
});
