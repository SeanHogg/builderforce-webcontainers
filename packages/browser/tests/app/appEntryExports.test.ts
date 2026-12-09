/** The `/app` entry re-exports the public helpers of `app/types.ts`, so consumers of the package entry can import them. */
import { describe, expect, it } from 'vitest';
import * as appEntry from '../../src/app.js';
import { ApplicationStartError, isStoppedByUser } from '../../src/app/types.js';

describe('app entry exports', () => {
  it('regression: isStoppedByUser is exported from the /app entry', () => {
    expect(appEntry.isStoppedByUser).toBe(isStoppedByUser);
  });

  it('keeps exporting ApplicationStartError from the /app entry', () => {
    expect(appEntry.ApplicationStartError).toBe(ApplicationStartError);
  });
});
