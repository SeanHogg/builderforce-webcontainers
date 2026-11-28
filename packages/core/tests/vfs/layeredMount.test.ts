/**
 * A pack mounted as a base layer (`mountSnapshot` into an empty file system) must
 * behave exactly like the same pack seeded eagerly (`seed`, which builds every
 * index entry up front): the eager file system is the oracle. Every scenario runs
 * on both and compares everything observable (listing orders included), then a
 * seeded random walk does the same over many operations.
 */
import { describe, expect, it, vi } from 'vitest';
import { VirtualFileSystem } from '../../src/vfs.js';
import { rootedFileSystem } from '../../src/rootedFs.js';
import { packFileSystem, readPack } from '../../src/vfs/pack.js';
import { PackReader } from '../../src/vfs/packReader.js';
import { mountSnapshot } from '../../src/vfs/snapshots.js';

function source(): VirtualFileSystem {
  const fs = new VirtualFileSystem();
  fs.writeFile('/package.json', '{"name":"x"}');
  fs.writeFile('/src/main.ts', 'main');
  fs.writeFile('/src/util.ts', 'util');
  fs.writeFile('/src/a.b', 'dot');
  fs.writeFile('/src.txt', 'a sibling of the src directory');
  fs.writeFile('/src/components/Button.tsx', 'button');
  fs.writeFile('/src/components/Input.tsx', 'input');
  fs.writeFile('/node_modules/lodash/index.js', 'lodash');
  fs.writeFile('/node_modules/lodash/package.json', '{}');
  fs.writeFile('/node_modules/left/x.js', 'x');
  fs.writeFile('/only/one.txt', 'one');
  fs.writeFile('/logo.png', new Uint8Array([137, 80, 78, 71]));
  fs.writeFile('/uni/é.txt', 'e acute');
  fs.writeFile('/uni/🌍.txt', 'globe');
  fs.writeFile('/sp ace/x.txt', 'space');
  fs.writeFile('/lone.txt', 'a\uD800b');
  fs.mkdir('/empty/nested');
  fs.mkdir('/src'); // implicit → explicit
  fs.mkdir('/keep');
  fs.writeFile('/keep/f.txt', 'f');
  return fs;
}

const EXTRA = ['/nope', '/src/new.ts', '/src/components/New.tsx', '/fresh', '/fresh/dir/file.txt', '/moved', '/moved/main.ts', '/src2', '/only/two.txt', '/a', '/a/b', '/a/b/c'];

/** Every path worth asking about: what exists, its ancestors, and some that do not. */
function probesOf(fs: VirtualFileSystem): string[] {
  const all = new Set<string>(['/', ...EXTRA]);
  for (const path of [...fs.list(), ...fs.explicitDirectories()]) {
    all.add(path);
    for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) all.add(path.slice(0, at));
  }
  return [...all];
}

const eager = (pack: ArrayBuffer): VirtualFileSystem => {
  const fs = new VirtualFileSystem();
  const { files, dirs } = readPack(pack);
  fs.seed(files, dirs);
  return fs;
};

const layered = (pack: ArrayBuffer): VirtualFileSystem => {
  const fs = new VirtualFileSystem();
  mountSnapshot(fs, { pack, ops: [], seq: 0 });
  return fs;
};

/** Everything the public API can tell about `fs` at `probes`. */
function observe(fs: VirtualFileSystem, probes: string[]) {
  return {
    list: fs.list(),
    explicit: fs.explicitDirectories(),
    flat: Object.entries(fs.toFlat()).map(([key, value]) => [key, typeof value === 'string' ? value : Array.from(value)]),
    probes: probes.map((path) => [path, fs.isFile(path), fs.isDirectory(path), fs.exists(path), fs.version(path), fs.mtime(path) !== undefined, fs.readdir(path), fs.entries(path), fs.readText(path)]),
  };
}

type Attempt = (fn: () => void) => void;
type Scenario = (fs: VirtualFileSystem, attempt: Attempt) => void;

/** Run `scenario` on a file system, returning what its watcher saw and what it threw. */
function run(fs: VirtualFileSystem, scenario: Scenario) {
  const events: string[] = [];
  const thrown: string[] = [];
  fs.watch((change) => events.push(JSON.stringify(change)), { promotions: true });
  scenario(fs, (fn) => {
    try {
      fn();
    } catch (error) {
      thrown.push((error as Error).message);
    }
  });
  return { events, thrown };
}

function expectSame(pack: ArrayBuffer, probes: string[], scenario: Scenario): void {
  const oracle = eager(pack);
  const subject = layered(pack);
  const expected = run(oracle, scenario);
  const actual = run(subject, scenario);
  expect(actual.thrown).toEqual(expected.thrown);
  expect(actual.events).toEqual(expected.events);
  expect(observe(subject, probes)).toEqual(observe(oracle, probes));
}

const SCENARIOS: Array<[string, Scenario]> = [
  ['nothing happens after the mount', () => {}],
  ['overwrites a mounted file', (fs) => fs.writeFile('/src/main.ts', 'changed')],
  ['overwrites a mounted file with bytes, then reads it', (fs) => {
    fs.writeFile('/src/main.ts', new Uint8Array([1, 2]));
    fs.readFile('/src/main.ts');
  }],
  ['adds a file beside mounted ones', (fs) => fs.writeFile('/src/new.ts', 'new')],
  ['adds a file in a new directory', (fs) => fs.writeFile('/fresh/dir/file.txt', 'f')],
  ['removes one of several siblings', (fs) => fs.rm('/src/util.ts')],
  ['removes the last file of an implicit directory (the directory goes)', (fs) => fs.rm('/only/one.txt')],
  ['removes the last file of an explicit directory (the directory stays)', (fs) => fs.rm('/keep/f.txt')],
  ['removes an explicit empty directory and its implicit parent goes', (fs) => fs.rm('/empty/nested')],
  ['removes an implicit parent of an explicit directory', (fs) => fs.rm('/empty')],
  ['removes a directory tree', (fs) => fs.rm('/node_modules')],
  ['removes the root', (fs) => fs.rm('/')],
  ['removes a file and writes it again (it moves to the end)', (fs) => {
    fs.rm('/src/main.ts');
    fs.writeFile('/src/main.ts', 'again');
  }],
  ['removes a directory and writes into it again', (fs) => {
    fs.rm('/src/components');
    fs.writeFile('/src/components/Button.tsx', 'again');
  }],
  ['removes everything and writes into the same place', (fs) => {
    fs.rm('/');
    fs.writeFile('/src/main.ts', 'phoenix');
    fs.mkdir('/keep');
  }],
  ['renames a file', (fs) => fs.rename('/src/util.ts', '/src/helpers.ts')],
  ['renames a directory', (fs) => fs.rename('/src', '/moved')],
  ['renames a directory after overwrites and a remove-and-rewrite (event order)', (fs) => {
    fs.writeFile('/src/util.ts', 'u2');
    fs.rm('/src/a.b');
    fs.writeFile('/src/a.b', 'rewritten');
    fs.rename('/src', '/moved');
  }],
  ['renames an explicit directory with files', (fs) => fs.rename('/keep', '/kept')],
  ['rename onto an existing path throws', (fs, attempt) => attempt(() => fs.rename('/src', '/only'))],
  ['rename of a missing path throws', (fs, attempt) => attempt(() => fs.rename('/nope', '/other'))],
  ['rename into itself throws', (fs, attempt) => attempt(() => fs.rename('/src', '/src/inner'))],
  ['promotes an implicit directory with mkdir', (fs) => fs.mkdir('/node_modules/left')],
  ['promoted, it outlives its last file', (fs) => {
    fs.mkdir('/only');
    fs.rm('/only/one.txt');
  }],
  ['mkdir of an explicit directory is silent', (fs) => fs.mkdir('/keep')],
  ['mkdir creates nested directories', (fs) => fs.mkdir('/a/b/c')],
  ['writing over a directory throws', (fs, attempt) => {
    attempt(() => fs.writeFile('/src', 'x'));
    attempt(() => fs.writeFile('/', 'x'));
  }],
  ['mkdir over a file throws', (fs, attempt) => attempt(() => fs.mkdir('/src.txt'))],
  ['writing below a file throws', (fs, attempt) => attempt(() => fs.writeFile('/src.txt/inner', 'x'))],
  ['overwrites every file, then removes everything', (fs) => {
    for (const path of fs.list()) fs.writeFile(path, 'again ' + path);
    fs.rm('/');
  }],
  ['changes the order of toFlat: overwrite keeps its place, remove-and-rewrite moves to the end', (fs) => {
    fs.writeFile('/package.json', 'p2');
    fs.rm('/src/a.b');
    fs.writeFile('/src/a.b', 'again');
    fs.writeFile('/zzz', 'last');
  }],
  ['works with non-ASCII paths', (fs) => {
    fs.rm('/uni/é.txt');
    fs.writeFile('/uni/é.txt', 'again');
    fs.rename('/uni', '/uni2');
  }],
  ['a directory named like a file prefix (src and src.txt)', (fs) => {
    fs.rm('/src');
    fs.mkdir('/src');
    fs.writeFile('/src/x', 'x');
  }],
];

describe('a mounted pack behaves exactly like the same pack seeded eagerly', () => {
  const pack = packFileSystem(source(), 0);
  const probes = probesOf(source());

  for (const [name, scenario] of SCENARIOS) {
    it(`regression: ${name}`, () => expectSame(pack, probes, scenario));
  }

  it('regression: ops applied right after the mount (as a start message carries them) land the same', () => {
    const fs = source();
    const snapshot = { pack, ops: [{ op: 'write', path: '/src/main.ts', content: 'edited' }, { op: 'remove', path: '/keep/f.txt' }, { op: 'mkdir', path: '/made' }] as const, seq: 0 };
    const oracle = new VirtualFileSystem();
    const { files, dirs } = readPack(pack);
    oracle.seed(files, dirs);
    const subject = new VirtualFileSystem();
    mountSnapshot(subject, { ...snapshot, ops: [...snapshot.ops] });
    for (const op of snapshot.ops) {
      if (op.op === 'write') oracle.writeFile(op.path, op.content);
      else if (op.op === 'mkdir') oracle.mkdir(op.path);
      else oracle.rm(op.path);
    }
    expect(observe(subject, probesOf(fs))).toEqual(observe(oracle, probesOf(fs)));
  });
});

describe('mounting', () => {
  it('reads no path and builds no index: a pack of thousands of files costs a handful of lookups', () => {
    const big = new VirtualFileSystem();
    for (let i = 0; i < 5000; i++) big.writeFile(`/node_modules/pkg${i % 50}/lib/f${i}.js`, `// ${i}`);
    big.writeFile('/package.json', '{}');
    const buffer = packFileSystem(big, 0);
    const all = vi.spyOn(PackReader.prototype, 'allPaths');
    const one = vi.spyOn(PackReader.prototype, 'path');
    try {
      const fs = layered(buffer);
      expect(all).not.toHaveBeenCalled();
      expect(one.mock.calls.length).toBeLessThan(200); // never one per file
      expect(fs.mountStats().pendingLazy).toBe(5001);
      expect(fs.readdir('/')).toEqual(['node_modules', 'package.json']);
      expect(fs.isFile('/node_modules/pkg7/lib/f2057.js')).toBe(true);
      expect(all).not.toHaveBeenCalled();
    } finally {
      all.mockRestore();
      one.mockRestore();
    }
  });

  it('is silent: no change event at the mount', () => {
    const fs = new VirtualFileSystem();
    const seen: string[] = [];
    fs.watch((change) => seen.push(change.type + change.path), { promotions: true });
    mountSnapshot(fs, { pack: packFileSystem(source(), 0), ops: [], seq: 0 });
    expect(seen).toEqual([]);
  });

  it('numbers versions as an eager seed does (file i is version i + 1) and keeps counting from there', () => {
    const buffer = packFileSystem(source(), 0);
    const subject = layered(buffer);
    const oracle = eager(buffer);
    for (const path of oracle.list()) expect(subject.version(path)).toBe(oracle.version(path));
    subject.writeFile('/fresh', 'x');
    oracle.writeFile('/fresh', 'x');
    expect(subject.version('/fresh')).toBe(oracle.version('/fresh'));
  });

  it('a second mount into a file system that already holds something seeds it, like the eager seed twice', () => {
    const first = packFileSystem(source(), 0);
    const other = new VirtualFileSystem();
    other.writeFile('/src/main.ts', 'other main');
    other.writeFile('/extra/e.txt', 'e');
    other.mkdir('/keep');
    const second = packFileSystem(other, 0);
    const subject = layered(first);
    mountSnapshot(subject, { pack: second, ops: [], seq: 0 });
    const oracle = eager(first);
    const { files, dirs } = readPack(second);
    oracle.seed(files, dirs);
    const probes = probesOf(oracle);
    expect(observe(subject, probes)).toEqual(observe(oracle, probes));
  });

  it('mounting into a directory view seeds it under the root, the eager way', () => {
    const base = new VirtualFileSystem();
    base.writeFile('/outside.txt', 'o');
    const view = rootedFileSystem(base, '/home/project');
    mountSnapshot(view, { pack: packFileSystem(source(), 0), ops: [], seq: 0 });
    expect(base.readText('/home/project/src/main.ts')).toBe('main');
    expect(view.readText('/src/main.ts')).toBe('main');
    expect(view.list()).toEqual(source().list());
    expect(view.explicitDirectories()).toEqual(source().explicitDirectories());
    expect(base.readText('/outside.txt')).toBe('o');
    expect(view.mountStats().pendingLazy).toBe(base.mountStats().pendingLazy);
  });
});

/** A deterministic generator (a linear congruential one): the same seed, the same walk. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

const NAMES = ['a', 'b', 'c', 'a.txt'];
const WALK_PROBES = (() => {
  const out: string[] = ['/'];
  const grow = (prefix: string, depth: number) => {
    if (depth === 0) return;
    for (const name of NAMES) {
      out.push(`${prefix}/${name}`);
      grow(`${prefix}/${name}`, depth - 1);
    }
  };
  grow('', 3);
  return out;
})();

type Step = { kind: number; path: string; other: string; text: string };

function steps(next: () => number, count: number): Step[] {
  const path = () =>
    '/' +
    Array.from({ length: 1 + Math.floor(next() * 3) }, () => NAMES[Math.floor(next() * NAMES.length)]!).join('/');
  return Array.from({ length: count }, () => ({ kind: Math.floor(next() * 8), path: path(), other: path(), text: 'v' + Math.floor(next() * 1000) }));
}

function apply(fs: VirtualFileSystem, step: Step): string {
  try {
    switch (step.kind) {
      case 0:
      case 1:
        fs.writeFile(step.path, step.text);
        break;
      case 2:
        fs.writeFile(step.path, new Uint8Array([step.text.length, 7]));
        break;
      case 3:
      case 4:
        fs.rm(step.path);
        break;
      case 5:
        fs.mkdir(step.path);
        break;
      case 6:
        fs.rename(step.path, step.other);
        break;
      default:
        fs.readFile(step.path);
    }
    return '';
  } catch (error) {
    return (error as Error).message;
  }
}

describe('a random walk over a mounted pack and its eager twin', () => {
  for (let seed = 1; seed <= 10; seed++) {
    it(`regression: seed ${seed}: every observable stays identical after every operation`, () => {
      const next = generator(seed);
      const origin = new VirtualFileSystem();
      for (const step of steps(next, 40)) apply(origin, step);
      const pack = packFileSystem(origin, 0);
      const oracle = eager(pack);
      const subject = layered(pack);
      const expectedEvents: string[] = [];
      const actualEvents: string[] = [];
      oracle.watch((change) => expectedEvents.push(JSON.stringify(change)), { promotions: true });
      subject.watch((change) => actualEvents.push(JSON.stringify(change)), { promotions: true });
      expect(observe(subject, WALK_PROBES)).toEqual(observe(oracle, WALK_PROBES));
      steps(next, 120).forEach((step, index) => {
        expect(apply(subject, step), `seed ${seed} step ${index} error`).toBe(apply(oracle, step));
        expect(actualEvents, `seed ${seed} step ${index} events`).toEqual(expectedEvents);
        expect(observe(subject, WALK_PROBES), `seed ${seed} step ${index} state`).toEqual(observe(oracle, WALK_PROBES));
      });
    });
  }
});
