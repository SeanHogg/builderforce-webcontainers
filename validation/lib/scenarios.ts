// Scenario discovery: a scenario is a project folder the runtime is asked to launch. Pure filesystem reads, no browser.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, delimiter, isAbsolute, join, resolve } from 'node:path';

export interface Scenario {
  name: string;
  label?: string;
  /** Absolute path of the project folder. */
  dir: string;
  environment?: string;
  expect?: { services?: string[] };
}

const SCENARIO_INDEX = 'scenarios.json';

/** A folder is a project when it holds `.builderforce/builderforce.json` (or the legacy root `builderforce.json`). */
function isProjectDir(dir: string): boolean {
  return existsSync(join(dir, '.builderforce', 'builderforce.json')) || existsSync(join(dir, 'builderforce.json'));
}

const isDirectory = (path: string) => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

function readIndex(file: string, root: string): Scenario[] {
  const fail = (problem: string): never => {
    throw new Error(`${file}: ${problem}`);
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    return fail(`not valid JSON (${error instanceof Error ? error.message : String(error)})`);
  }
  if (!Array.isArray(parsed)) return fail('must be a JSON array of { name, dir, ... } entries');
  const seen = new Set<string>();
  return parsed.map((entry: unknown, index): Scenario => {
    const at = `entry ${index}`;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return fail(`${at} must be an object`);
    const e = entry as Record<string, unknown>;
    if (typeof e.name !== 'string' || e.name === '') return fail(`${at} needs a non-empty string "name"`);
    if (seen.has(e.name)) return fail(`${at}: duplicate name "${e.name}"`);
    seen.add(e.name);
    if (typeof e.dir !== 'string' || e.dir === '') return fail(`"${e.name}" needs a non-empty string "dir"`);
    if (e.label !== undefined && typeof e.label !== 'string') return fail(`"${e.name}": "label" must be a string`);
    if (e.environment !== undefined && typeof e.environment !== 'string') return fail(`"${e.name}": "environment" must be a string`);
    let expectServices: string[] | undefined;
    if (e.expect !== undefined) {
      const ex = e.expect as { services?: unknown };
      if (typeof ex !== 'object' || ex === null || Array.isArray(ex)) return fail(`"${e.name}": "expect" must be an object`);
      if (ex.services !== undefined) {
        if (!Array.isArray(ex.services) || ex.services.some((s) => typeof s !== 'string')) return fail(`"${e.name}": "expect.services" must be an array of strings`);
        expectServices = ex.services as string[];
      }
    }
    const dir = isAbsolute(e.dir) ? e.dir : resolve(root, e.dir);
    if (!isDirectory(dir)) return fail(`"${e.name}": dir "${e.dir}" is not a folder (looked for ${dir})`);
    return {
      name: e.name,
      ...(e.label !== undefined ? { label: e.label as string } : {}),
      dir,
      ...(e.environment !== undefined ? { environment: e.environment as string } : {}),
      ...(expectServices ? { expect: { services: expectServices } } : {}),
    };
  });
}

const byName = (a: Scenario, b: Scenario) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * The scenarios under `root`: its `scenarios.json` when present; else `root` itself when it is a project; else every
 * immediate subfolder that is a project (name = folder name). Sorted by name. A malformed index throws.
 */
export function discoverScenarios(root: string): Scenario[] {
  const abs = resolve(root);
  if (!isDirectory(abs)) throw new Error(`${abs}: scenarios folder does not exist`);
  const index = join(abs, SCENARIO_INDEX);
  if (existsSync(index)) return readIndex(index, abs).sort(byName);
  if (isProjectDir(abs)) return [{ name: basename(abs), dir: abs }];
  return readdirSync(abs, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules' && isProjectDir(join(abs, entry.name)))
    .map((entry): Scenario => ({ name: entry.name, dir: join(abs, entry.name) }))
    .sort(byName);
}

/** The scenario roots named by `BFWC_SCENARIOS` (a `path.delimiter` list) and any `--scenarios <dir>` flags; empty when neither is set. */
export function scenarioRoots(env: Record<string, string | undefined>, flagValues: readonly string[] = []): string[] {
  const fromEnv = (env.BFWC_SCENARIOS ?? '').split(delimiter).map((part) => part.trim()).filter(Boolean);
  return [...fromEnv, ...flagValues];
}

/** Every scenario under every root, sorted by name; the same name from two roots throws. */
export function discoverAll(roots: readonly string[]): Scenario[] {
  const all = new Map<string, { scenario: Scenario; root: string }>();
  for (const root of roots) {
    for (const scenario of discoverScenarios(root)) {
      const earlier = all.get(scenario.name);
      if (earlier) throw new Error(`scenario "${scenario.name}" is defined under both ${earlier.root} and ${root}`);
      all.set(scenario.name, { scenario, root });
    }
  }
  return [...all.values()].map((v) => v.scenario).sort(byName);
}
