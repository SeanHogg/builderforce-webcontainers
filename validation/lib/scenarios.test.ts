import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverAll, discoverScenarios, scenarioRoots } from './scenarios';

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'bfwc-scn-test-'));
  temps.push(dir);
  return dir;
};
const write = (path: string, text = '{}') => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
};
const project = (dir: string) => write(join(dir, '.builderforce', 'builderforce.json'));

describe('discoverScenarios', () => {
  it('reads scenarios.json, resolving dir against the root and keeping optional fields', () => {
    const root = tmp();
    mkdirSync(join(root, 'kits', 'a'), { recursive: true });
    write(join(root, 'scenarios.json'), JSON.stringify([{ name: 'a', label: 'Kit A', dir: 'kits/a', environment: 'browser', expect: { services: ['web'] } }]));
    expect(discoverScenarios(root)).toEqual([{ name: 'a', label: 'Kit A', dir: join(root, 'kits', 'a'), environment: 'browser', expect: { services: ['web'] } }]);
  });

  it('discovers immediate subfolders with a manifest, ignoring other folders', () => {
    const root = tmp();
    project(join(root, 'api'));
    project(join(root, 'web'));
    mkdirSync(join(root, 'docs'));
    expect(discoverScenarios(root).map((s) => s.name)).toEqual(['api', 'web']);
  });

  it('accepts the legacy root builderforce.json', () => {
    const root = tmp();
    write(join(root, 'old', 'builderforce.json'));
    expect(discoverScenarios(root).map((s) => s.name)).toEqual(['old']);
  });

  it('treats the root itself as a scenario when it is a project', () => {
    const root = tmp();
    project(root);
    const found = discoverScenarios(root);
    expect(found).toHaveLength(1);
    expect(found[0]!.dir).toBe(root);
  });

  it('sorts by name', () => {
    const root = tmp();
    for (const n of ['zeta', 'alpha', 'mid']) project(join(root, n));
    expect(discoverScenarios(root).map((s) => s.name)).toEqual(['alpha', 'mid', 'zeta']);
  });

  it('names the file and the problem for a malformed index', () => {
    const root = tmp();
    const index = join(root, 'scenarios.json');
    write(index, '{"not":"an array"}');
    expect(() => discoverScenarios(root)).toThrow(new RegExp(`${index.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}: must be a JSON array`));
    write(index, '[{"name":"x"}]');
    expect(() => discoverScenarios(root)).toThrow(/needs a non-empty string "dir"/);
    write(index, '[{"name":"x","dir":"missing"}]');
    expect(() => discoverScenarios(root)).toThrow(/is not a folder/);
    write(index, 'nope');
    expect(() => discoverScenarios(root)).toThrow(/not valid JSON/);
  });
});

describe('scenarioRoots / discoverAll', () => {
  it('splits BFWC_SCENARIOS on the path delimiter and appends --scenarios flags', () => {
    expect(scenarioRoots({ BFWC_SCENARIOS: ['a', 'b'].join(delimiter) }, ['c'])).toEqual(['a', 'b', 'c']);
    expect(scenarioRoots({}, [])).toEqual([]);
  });

  it('merges several roots sorted by name, and rejects a name defined twice', () => {
    const one = tmp();
    const two = tmp();
    project(join(one, 'b'));
    project(join(two, 'a'));
    expect(discoverAll([one, two]).map((s) => s.name)).toEqual(['a', 'b']);
    project(join(two, 'b'));
    expect(() => discoverAll([one, two])).toThrow(/scenario "b" is defined under both/);
  });
});
