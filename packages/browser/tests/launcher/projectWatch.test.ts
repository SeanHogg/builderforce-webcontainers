/**
 * The project watch with `.gitignore` rules (`projectWatch.ts`), driven through a fake `fs.watch` so
 * events arrive when the test says.
 */
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectChange } from '../../src/launcher/protocol.js';
import { createProjectIgnore } from '../../src/launcher/server/projectIgnore.js';
import { createProjectWatch } from '../../src/launcher/server/projectWatch.js';
import { tempProject } from './launcherHelpers.js';

const fake = vi.hoisted(() => ({ emit: undefined as undefined | ((event: string, filename: string) => void) }));
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  watch: (_root: string, _options: unknown, listener: (event: string, filename: string) => void) => {
    fake.emit = listener;
    return { on: () => undefined, close: () => undefined };
  },
}));

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function watching(files: Record<string, string>) {
  const made = tempProject(files);
  cleanups.push(made.cleanup);
  const root = realpathSync(made.dir);
  const ignore = createProjectIgnore(root);
  await ignore.refresh('');
  const watch = createProjectWatch(root, { debounceMs: 5, ignore });
  const batches: ProjectChange[][] = [];
  const errors: string[] = [];
  watch.subscribe({ changes: (changes) => batches.push(changes), error: (message) => errors.push(message) });
  cleanups.push(() => watch.close());
  return { root, batches, errors };
}

describe('createProjectWatch with ignore rules', () => {
  it('regression: an ignored path is not reported', async () => {
    const { batches, errors } = await watching({ '.gitignore': '*.log\n', 'a.log': 'a', 'b.txt': 'b' });
    fake.emit!('change', 'a.log');
    fake.emit!('change', 'b.txt');
    await vi.waitFor(() => expect(batches).toHaveLength(1));
    expect(batches[0]).toEqual([{ path: 'b.txt', content: 'b' }]);
    expect(errors).toEqual([]);
  });

  it('regression: events in the same burst as a .gitignore edit are judged by the new rules', async () => {
    const { root, batches } = await watching({ '.gitignore': '*.log\n', 'a.log': 'a' });
    writeFileSync(join(root, '.gitignore'), '');
    fake.emit!('change', '.gitignore');
    fake.emit!('change', 'a.log');
    await vi.waitFor(() => expect(batches).toHaveLength(1));
    expect(batches[0]).toEqual([
      { path: '.gitignore', content: '' },
      { path: 'a.log', content: 'a' },
    ]);
  });
});
