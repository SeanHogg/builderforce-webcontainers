import { describe, expect, it } from 'vitest';
import { globToRegExp } from '../src/glob.js';

describe('globToRegExp', () => {
  it('keeps `*` and `?` within one path segment', () => {
    expect(globToRegExp('/src/*.ts').test('/src/a.ts')).toBe(true);
    expect(globToRegExp('/src/*.ts').test('/src/deep/a.ts')).toBe(false);
    expect(globToRegExp('/src/?.ts').test('/src/ab.ts')).toBe(false);
  });

  it('spans directories with a double star, including none', () => {
    const matcher = globToRegExp('/src/**/*.tmp');
    expect(matcher.test('/src/a.tmp')).toBe(true);
    expect(matcher.test('/src/x/y/a.tmp')).toBe(true);
    expect(matcher.test('/other/a.tmp')).toBe(false);
  });

  it('matches the whole path and treats other characters literally', () => {
    expect(globToRegExp('/a.b/(c)').test('/a.b/(c)')).toBe(true);
    expect(globToRegExp('/a.b').test('/axb')).toBe(false);
    expect(globToRegExp('/a').test('/a/b')).toBe(false);
  });
});
