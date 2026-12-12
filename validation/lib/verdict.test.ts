import { describe, expect, it } from 'vitest';
import { isSettled, verdictOf } from './verdict';

const view = (...services: Array<{ id: string; state: string; [k: string]: unknown }>) => ({ services }) as never;

describe('verdictOf', () => {
  it('all ready or running is ok', () => {
    const v = verdictOf(view({ id: 'api', state: 'running' }, { id: 'web', state: 'ready' }));
    expect(v.ok).toBe(true);
    expect(v.settled).toBe(true);
    expect(v.problems).toEqual([]);
  });

  it('a finished one-off (stopped, finished) counts as up', () => {
    expect(verdictOf(view({ id: 'migrate', state: 'stopped', finished: true }, { id: 'web', state: 'running' })).ok).toBe(true);
  });

  it('one failed service is not ok and carries its reason', () => {
    const v = verdictOf(view({ id: 'api', state: 'running' }, { id: 'web', state: 'failed', lastError: { phase: 'start', message: 'EADDRINUSE' } }));
    expect(v.ok).toBe(false);
    expect(v.services.find((s) => s.id === 'web')).toEqual({ id: 'web', state: 'failed', reason: 'start: EADDRINUSE' });
    expect(v.problems.join('\n')).toContain('web: failed (start: EADDRINUSE)');
  });

  it('a missing expected service is not ok', () => {
    const v = verdictOf(view({ id: 'web', state: 'running' }), { services: ['web', 'api'] });
    expect(v.ok).toBe(false);
    expect(v.problems).toEqual(['api: expected service is missing from the environment']);
  });

  it('a null view at timeout is "no frame from the page"', () => {
    const v = verdictOf(null, undefined, true);
    expect(v.ok).toBe(false);
    expect(v.problems).toEqual(['no frame from the page']);
  });

  it('a service still starting is unsettled, and a failure once the timeout has passed', () => {
    const starting = view({ id: 'web', state: 'starting' });
    expect(verdictOf(starting).settled).toBe(false);
    expect(verdictOf(starting).ok).toBe(false);
    expect(verdictOf(starting, undefined, true).problems).toEqual(['web: still starting at the timeout']);
  });
});

describe('verdictOf: empty and unmet environments', () => {
  it('regression: an empty services list is never settled or ok (every() on [] is vacuously true)', () => {
    const v = verdictOf(view());
    expect(v.settled).toBe(false);
    expect(v.ok).toBe(false);
  });

  it('regression: at the timeout an empty environment fails with "no services in the environment"', () => {
    const v = verdictOf(view(), undefined, true);
    expect(v.ok).toBe(false);
    expect(v.problems).toEqual(['no services in the environment']);
  });

  it('regression: at the timeout an unmet expect.services fails naming the missing ids, and is unsettled before it', () => {
    const only = view({ id: 'web', state: 'running' });
    expect(verdictOf(only, { services: ['web', 'api', 'db'] }).settled).toBe(false);
    const v = verdictOf(only, { services: ['web', 'api', 'db'] }, true);
    expect(v.ok).toBe(false);
    expect(v.problems).toEqual(['api: expected service is missing from the environment', 'db: expected service is missing from the environment']);
  });

  it('regression: a failed service that will restart is not terminal, so the view is not settled', () => {
    const retrying = view({ id: 'api', state: 'failed', lastError: { phase: 'start', message: 'boom', willRestart: true } });
    expect(isSettled(retrying)).toBe(false);
    expect(verdictOf(retrying).settled).toBe(false);
    const final = view({ id: 'api', state: 'failed', lastError: { phase: 'start', message: 'boom', willRestart: false } });
    expect(isSettled(final)).toBe(true);
  });
});

describe('isSettled', () => {
  it('needs a view with every service terminal', () => {
    expect(isSettled(null)).toBe(false);
    expect(isSettled(view({ id: 'a', state: 'running' }, { id: 'b', state: 'preparing' }))).toBe(false);
    expect(isSettled(view({ id: 'a', state: 'running' }, { id: 'b', state: 'failed' }))).toBe(true);
  });
});
