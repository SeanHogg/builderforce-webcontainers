/** `isStoppedByUser`: the launcher's Start handler ignores a start the user's own Stop cut short. */
import { describe, expect, it } from 'vitest';
import { ApplicationStartError, isStoppedByUser, type ServiceError } from '../../src/app/types.js';

const failure = (phase: ServiceError['phase']): ServiceError => ({ serviceId: 'web', phase, message: 'x', willRestart: false });

describe('isStoppedByUser', () => {
  it('regression: an ApplicationStartError whose failures are all stopped is ignored', () => {
    expect(isStoppedByUser(new ApplicationStartError([failure('stopped')]))).toBe(true);
    expect(isStoppedByUser(new ApplicationStartError([failure('stopped'), failure('stopped')]))).toBe(true);
  });

  it('regression: any other phase is reported', () => {
    expect(isStoppedByUser(new ApplicationStartError([failure('declined')]))).toBe(false);
    expect(isStoppedByUser(new ApplicationStartError([failure('stopped'), failure('declined')]))).toBe(false);
  });

  it('is false for other errors and for an empty failure list', () => {
    expect(isStoppedByUser(new Error('boom'))).toBe(false);
    expect(isStoppedByUser(undefined)).toBe(false);
    expect(isStoppedByUser(new ApplicationStartError([]))).toBe(false);
  });
});
