// @vitest-environment jsdom
/** A page reload restarts the launch (and says so): the tab keeps its launch token in sessionStorage. */
import { afterEach, describe, expect, it } from 'vitest';
import { isLaunchToken } from '../../src/launcher/page/launchConfig.js';
import { forgetLaunch, LAUNCH_TOKEN_KEY, resumeLaunch } from '../../src/launcher/page/launchSession.js';

const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345';
const hashOf = (token: string) => `#token=${token}`;

afterEach(() => sessionStorage.clear());

describe('resumeLaunch', () => {
  const store = () => sessionStorage;

  it('regression: a reload with no hash resumes the stored token and reports reloaded', () => {
    expect(resumeLaunch(hashOf(TOKEN), store)).toEqual({ token: TOKEN, reloaded: false });
    expect(resumeLaunch('', store)).toEqual({ token: TOKEN, reloaded: true });
  });
  it('a fresh hash token on a first visit is not a reload, and is stored', () => {
    expect(resumeLaunch(hashOf(TOKEN), store)).toEqual({ token: TOKEN, reloaded: false });
    expect(sessionStorage.getItem(LAUNCH_TOKEN_KEY)).toBe(TOKEN);
  });
  it('the same hash token again is a reload', () => {
    resumeLaunch(hashOf(TOKEN), store);
    expect(resumeLaunch(hashOf(TOKEN), store)).toEqual({ token: TOKEN, reloaded: true });
  });
  it('a different hash token replaces the stored one and is a first load', () => {
    resumeLaunch(hashOf(TOKEN), store);
    const other = `${TOKEN}-other`;
    expect(resumeLaunch(hashOf(other), store)).toEqual({ token: other, reloaded: false });
    expect(sessionStorage.getItem(LAUNCH_TOKEN_KEY)).toBe(other);
  });
  it('no hash and nothing stored is no launch', () => {
    expect(resumeLaunch('', store)).toBeNull();
  });
  it('an invalid stored value is no launch', () => {
    sessionStorage.setItem(LAUNCH_TOKEN_KEY, 'short');
    expect(resumeLaunch('', store)).toBeNull();
  });
  it('regression: a malformed hash token is no launch, even with a valid stored token', () => {
    sessionStorage.setItem(LAUNCH_TOKEN_KEY, TOKEN);
    expect(resumeLaunch('#token=short', store)).toBeNull();
  });
  it('a missing storage still runs a hash token, with no fallback', () => {
    expect(resumeLaunch(hashOf(TOKEN), () => undefined)).toEqual({ token: TOKEN, reloaded: false });
    expect(resumeLaunch('', () => undefined)).toBeNull();
  });
  it('throwing storage: the hash token works, there is no fallback', () => {
    const blocked = () => ({
      getItem: (): string | null => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    });
    expect(resumeLaunch(hashOf(TOKEN), blocked)).toEqual({ token: TOKEN, reloaded: false });
    expect(resumeLaunch('', blocked)).toBeNull();
  });
  it('a setItem-only failure keeps reloaded true for the same token', () => {
    sessionStorage.setItem(LAUNCH_TOKEN_KEY, TOKEN);
    const readOnly = () => ({
      getItem: (key: string) => sessionStorage.getItem(key),
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: (key: string) => sessionStorage.removeItem(key),
    });
    expect(resumeLaunch(hashOf(TOKEN), readOnly)).toEqual({ token: TOKEN, reloaded: true });
  });
});

describe('forgetLaunch', () => {
  it('removes the stored token, so a reload has nothing to resume', () => {
    resumeLaunch(hashOf(TOKEN), () => sessionStorage);
    forgetLaunch(() => sessionStorage);
    expect(sessionStorage.getItem(LAUNCH_TOKEN_KEY)).toBeNull();
    expect(resumeLaunch('', () => sessionStorage)).toBeNull();
  });
  it('swallows a throwing or missing storage', () => {
    expect(() =>
      forgetLaunch(() => ({
        getItem: () => null,
        setItem: () => undefined,
        removeItem: () => {
          throw new Error('blocked');
        },
      })),
    ).not.toThrow();
    expect(() => forgetLaunch(() => undefined)).not.toThrow();
  });
});

describe('isLaunchToken', () => {
  it('accepts 16 to 128 URL-safe characters', () => {
    expect(isLaunchToken('a'.repeat(16))).toBe(true);
    expect(isLaunchToken('a'.repeat(128))).toBe(true);
  });
  it('rejects 15 and 129 characters, other characters, null and undefined', () => {
    expect(isLaunchToken('a'.repeat(15))).toBe(false);
    expect(isLaunchToken('a'.repeat(129))).toBe(false);
    expect(isLaunchToken(`${'a'.repeat(15)} `)).toBe(false);
    expect(isLaunchToken(null)).toBe(false);
    expect(isLaunchToken(undefined)).toBe(false);
  });
});
