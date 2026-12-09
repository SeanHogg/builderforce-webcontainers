/** `filterLogLines` / `logFilterFacets`: the merged log view's one filter. */
import { describe, expect, it } from 'vitest';
import { filterLogLines, logFilterFacets } from '../../../src/app/view/index.js';

const lines = [
  { serviceId: 'web', source: 'output', text: 'Listening on :3000' },
  { serviceId: 'api', source: 'output', text: 'GET /health 200' },
  { serviceId: 'api', source: 'runtime', text: 'restarting after exit 1' },
  { serviceId: 'web', source: 'runtime', text: 'ready' },
];

describe('filterLogLines', () => {
  it('no criteria returns the lines unchanged', () => {
    expect(filterLogLines(lines)).toBe(lines);
    expect(filterLogLines(lines, { service: null, source: '', text: '   ' })).toBe(lines);
  });

  it('filters by service, by source and by both', () => {
    expect(filterLogLines(lines, { service: 'api' }).map((l) => l.text)).toEqual(['GET /health 200', 'restarting after exit 1']);
    expect(filterLogLines(lines, { source: 'runtime' }).map((l) => l.serviceId)).toEqual(['api', 'web']);
    expect(filterLogLines(lines, { service: 'web', source: 'runtime' }).map((l) => l.text)).toEqual(['ready']);
  });

  it('searches text as a case-insensitive substring, trimmed', () => {
    expect(filterLogLines(lines, { text: ' LISTENING ' }).map((l) => l.serviceId)).toEqual(['web']);
    expect(filterLogLines(lines, { text: '/health', service: 'web' })).toEqual([]);
  });

  it('regression: a regex-looking search is literal, and order is preserved', () => {
    expect(filterLogLines(lines, { text: '.*' })).toEqual([]);
    expect(filterLogLines(lines, { text: 'e' }).map((l) => l.text)).toEqual(['Listening on :3000', 'GET /health 200', 'restarting after exit 1', 'ready']);
  });
});

describe('logFilterFacets', () => {
  it('lists the distinct services and sources in first-seen order', () => {
    expect(logFilterFacets(lines)).toEqual({ services: ['web', 'api'], sources: ['output', 'runtime'] });
    expect(logFilterFacets([])).toEqual({ services: [], sources: [] });
  });
});
