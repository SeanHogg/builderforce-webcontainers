import { expect, it, vi } from 'vitest';
import { startPreviewRuntime } from '../../src/host.js';
import { loadEsbuildWasm } from '../../src/esbuildWasm.js';
import { runtimeDeps } from '../../src/launcher/page/runtimeDeps.js';

vi.mock('../../src/host.js', () => ({ startPreviewRuntime: vi.fn() }));
vi.mock('../../src/esbuildWasm.js', () => ({ loadEsbuildWasm: vi.fn() }));

it('waits for the first dev-server transform before starting esbuild and allows a retry', async () => {
  await runtimeDeps.startPreviewRuntime({ relayUrl: 'https://preview.test/relay.html' });
  expect(loadEsbuildWasm).not.toHaveBeenCalled();
  const compiler = vi.mocked(startPreviewRuntime).mock.calls[0]![0].transformer!;
  const transform = vi.fn().mockResolvedValue({ code: 'export const n = 1;' });
  vi.mocked(loadEsbuildWasm).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ transform } as unknown as Awaited<ReturnType<typeof loadEsbuildWasm>>);
  const compile = () => compiler.transform('export const n: number = 1;', {
    loader: 'ts', sourcefile: '/a.ts', define: {}, jsx: { runtime: 'automatic', importSource: 'react' },
  });
  await expect(compile()).rejects.toThrow('offline');
  await expect(compile()).resolves.toEqual({ code: 'export const n = 1;' });
  expect(transform).toHaveBeenCalledWith('export const n: number = 1;', expect.objectContaining({ loader: 'ts', sourcefile: '/a.ts' }));
});
