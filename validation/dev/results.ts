// Where a `check` run is recorded: validation/.results/scenarios-<timestamp>.json (gitignored).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ScenarioResult } from '../lib/scenarioRun';
import { VALIDATION_DIR } from '../lib/paths.mjs';
import { timestamp } from './format';

export function writeScenarioResults(results: readonly ScenarioResult[], when = new Date()): string {
  const dir = join(VALIDATION_DIR, '.results');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `scenarios-${timestamp(when)}.json`);
  writeFileSync(file, JSON.stringify({ at: when.toISOString(), ok: results.every((r) => r.ok), results }, null, 2));
  return file;
}
