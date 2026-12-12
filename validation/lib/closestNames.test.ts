import { describe, expect, it } from 'vitest';
import { closestNames } from './closestNames';

const names = ['growth-workforce', 'react-api', 'web', 'growth-site'];

describe('closestNames', () => {
  it('finds a near miss by edit distance', () => {
    expect(closestNames('growth-workers', names)).toEqual(['growth-workforce']);
  });

  it('puts prefix matches before substring matches before edit-distance matches', () => {
    expect(closestNames('growth', names)).toEqual(['growth-site', 'growth-workforce']);
    expect(closestNames('api', names)[0]).toBe('react-api');
    expect(closestNames('wev', names)).toEqual(['web']);
  });

  it('regression: the edit distance stays below the shorter name\'s length, so "api" does not suggest "web"', () => {
    expect(closestNames('api', ['web'])).toEqual([]);
    expect(closestNames('wev', ['web'])).toEqual(['web']);
  });

  it('regression: a one-character scenario name is not suggested for every longer input', () => {
    expect(closestNames('react-api', ['a', 'react-apps'])).toEqual(['react-apps']);
    expect(closestNames('a', ['a'])).toEqual(['a']);
  });

  it('is case-insensitive, honours max and returns nothing for no match or empty input', () => {
    expect(closestNames('REACT-API', names)).toEqual(['react-api']);
    expect(closestNames('growth', names, 1)).toHaveLength(1);
    expect(closestNames('zzzzzzzzzz', names)).toEqual([]);
    expect(closestNames('', names)).toEqual([]);
    expect(closestNames('web', [])).toEqual([]);
  });
});
