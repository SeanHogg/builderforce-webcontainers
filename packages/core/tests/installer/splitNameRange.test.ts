/** The one `name@range` splitter shared by CLI specs, override selectors and patchedDependencies keys. */
import { describe, expect, it } from 'vitest';
import { parseInstallSpec, splitNameRange } from '../../src/installer/spec.js';

describe('splitNameRange', () => {
  it('splits at the @ after the name; a scope is part of the name', () => {
    expect(splitNameRange('zod')).toEqual({ name: 'zod', range: '' });
    expect(splitNameRange('zod@^3')).toEqual({ name: 'zod', range: '^3' });
    expect(splitNameRange('@s/x')).toEqual({ name: '@s/x', range: '' });
    expect(splitNameRange('@s/x@>=1 <2')).toEqual({ name: '@s/x', range: '>=1 <2' });
    expect(splitNameRange('vite@>=8 <8.3.3')).toEqual({ name: 'vite', range: '>=8 <8.3.3' });
  });

  it('parseInstallSpec reads the same split', () => {
    expect(parseInstallSpec('@s/x@^2')).toMatchObject({ name: '@s/x', registryName: '@s/x', range: '^2' });
    expect(parseInstallSpec('react')).toMatchObject({ name: 'react', range: '' });
  });
});
