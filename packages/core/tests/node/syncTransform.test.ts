import { describe, expect, it } from 'vitest';
import { transformSync } from '../../src/node/syncTransform.js';

describe('syncTransform', () => {
  it('strips types and turns import/export into require/exports for cjs', () => {
    const { code, map, warnings } = transformSync("import fs from 'fs';\nconst x: number = fs.sep.length;\nexport default x;\nexport const y: string = 'a';", { loader: 'ts', format: 'cjs' });
    expect(code).not.toContain(': number');
    expect(code).not.toContain(': string');
    expect(code).toContain('require(');
    expect(code).toMatch(/exports. ?default/);
    expect(code).not.toMatch(/^import /m);
    expect(map).toBe('');
    expect(warnings).toEqual([]);
  });

  it('compiles TSX to createElement calls', () => {
    const { code } = transformSync('const A = (p: { n: number }) => <div id="a">{p.n}</div>;', { loader: 'tsx', format: 'cjs' });
    expect(code).toContain('React.createElement');
    expect(code).not.toContain('{ n: number }');
  });

  it('keeps import statements for esm output', () => {
    const { code } = transformSync("import { a } from './a';\nexport const b: number = a;", { loader: 'ts', format: 'esm' });
    expect(code).toContain("import { a } from './a'");
    expect(code).toContain('export const b');
    expect(code).not.toContain(': number');
  });

  it('keeps modern syntax as written (no downleveling)', () => {
    const { code } = transformSync('const v = a?.b ?? 1;', { loader: 'js' });
    expect(code).toContain('?.');
    expect(code).toContain('??');
  });

  it('produces a map with sourcesContent on request, and none otherwise', () => {
    const external = transformSync('const x: number = 1;', { loader: 'ts', sourcefile: 'a.ts', sourcemap: true });
    const parsed = JSON.parse(external.map);
    expect(parsed.version).toBe(3);
    expect(parsed.sourcesContent).toEqual(['const x: number = 1;']);
    expect(transformSync('const x = 1;', { loader: 'ts' }).map).toBe('');
  });

  it('throws an esbuild-shaped error on invalid syntax', () => {
    let caught: (Error & { errors?: unknown[] }) | undefined;
    try {
      transformSync('const = ;', { loader: 'ts', sourcefile: 'bad.ts' });
    } catch (error) {
      caught = error as Error & { errors?: unknown[] };
    }
    expect(caught?.message).toContain('bad.ts');
    expect(caught?.errors).toHaveLength(1);
  });
});
