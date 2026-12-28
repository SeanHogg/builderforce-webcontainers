import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { dirname, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { buildSync } = createRequire(new URL('../../packages/browser/package.json', import.meta.url))('esbuild');
const base = process.argv[2] ?? '3702d4c';

// Compare the two algorithms with the same helpers and inputs, independent of dist.
function load(file, previous, resolveModule = require) {
  const contents = previous ? execFileSync('git', ['show', base + ':' + file], { encoding: 'utf8' }) : readFileSync(file, 'utf8');
  const output = buildSync({
    stdin: { contents, resolveDir: resolve(dirname(file)), loader: 'ts' },
    bundle: true, write: false, platform: 'node', format: 'cjs',
  });
  const module = { exports: {} };
  Function('module', 'exports', 'require', output.outputFiles[0].text)(module, module.exports, resolveModule);
  return module.exports;
}

const graph = Array.from({ length: 3000 }, (_, i) => ({ from: 'root', to: 'p' + i }));
const roots = Array.from({ length: 100 }, (_, i) => '/projects/p' + i);
const paths = roots.flatMap((root) => Array.from({ length: 100 }, (_, i) => root + '/file' + i + '.ts')).sort();

function scenarios(previous) {
  const { predictFromGraph } = load('packages/browser/src/prefetch/predictor.ts', previous);
  const { createParseConfigHost } = load('packages/core/src/check/projects.ts', previous);
  return {
    prefetch(edges) {
      return predictFromGraph('root', { edges }, new Map());
    },
    projects(files) {
      const host = createParseConfigHost({ list: () => files }, {});
      return roots.map((root) => host.readDirectory(root, ['.ts'], [], ['**/*.ts']));
    },
  };
}

const before = scenarios(true);
const after = scenarios(false);
for (const [scenario, input] of Object.entries({ prefetch: graph, projects: paths })) {
  const runs = [before[scenario], after[scenario]];
  const counts = [0, 0];
  // Instrument element visits separately so instrumentation never enters the timer.
  const outputs = runs.map((run, side) => run(new Proxy(input, {
    get(target, key) {
      if (typeof key === 'string' && /^\d+$/.test(key)) counts[side]++;
      return target[key];
    },
  })));
  assert.deepEqual(outputs[0], outputs[1]);
  assert.ok(counts[1] <= counts[0], scenario + ' visited more elements than the baseline');
  const samples = [[], []];
  for (let round = 0; round < 13; round++) {
    for (const side of round % 2 ? [1, 0] : [0, 1]) {
      const start = performance.now();
      runs[side](input);
      if (round >= 2) samples[side].push(performance.now() - start);
    }
  }
  console.log(scenario, { elementVisits: counts, medianMs: samples.map((values) => +values.sort((a, b) => a - b)[5].toFixed(2)) });
}

// Same-turn writes to an existing directory. Count calls against an in-memory filesystem
// so scheduling and OS cache state do not affect the results.
async function diagnostics(previous) {
  const calls = { lstat: 0, realpath: 0, stat: 0, appendFile: 0 };
  const directory = { isDirectory: () => true, isSymbolicLink: () => false };
  let content = '';
  const disk = {
    async realpath(path) { calls.realpath++; return path; },
    async stat() { calls.stat++; return directory; },
    async lstat(path) {
      calls.lstat++;
      return path.endsWith('.jsonl') ? { size: content.length, isSymbolicLink: () => false } : directory;
    },
    async appendFile(_path, chunk) {
      calls.appendFile++;
      content += chunk;
    },
  };
  const { createDiagnosticsWriter } = load('packages/browser/src/launcher/server/diagnosticsWriter.ts', previous,
    (id) => id === 'node:fs/promises' ? disk : require(id));
  const writer = createDiagnosticsWriter(resolve('project'), () => '.builderforce/diagnostics');
  const entries = Array.from({ length: 100 }, (_, i) => ({ i }));
  const result = await Promise.all(entries.map((entry) => writer.write('setup', entry)));
  assert.ok(result.every(Boolean));
  assert.deepEqual(content.trim().split('\n').map((line) => JSON.parse(line)), entries);
  return calls;
}

const baseline = await diagnostics(true);
const candidate = await diagnostics(false);
assert.equal(candidate.appendFile, 1);
console.log('diagnostic operations', { before: baseline, after: candidate });
