// Real projects (the Builderforce starter kits, or any folder) launched on THIS build and judged by the environment channel.
// Set BFWC_SCENARIOS to a folder of projects (or a `scenarios.json` index); see docs/validation-harness.md.
import { expect, test } from '../lib/harness';
import { failureMessage, runScenario } from '../lib/scenarioRun';
import { discoverAll, scenarioRoots } from '../lib/scenarios';

const roots = scenarioRoots(process.env);
const SCENARIO_TIMEOUT_MS = 600_000;

test.describe.configure({ mode: 'parallel', timeout: SCENARIO_TIMEOUT_MS + 60_000 });

test.describe('13 Scenarios', () => {
  if (roots.length === 0) {
    test('scenarios', () => {
      test.skip(true, 'BFWC_SCENARIOS not set: point it at a folder of projects (e.g. `pnpm kits:export` in Builderforce.ai/packages/ide-templates)');
    });
    return;
  }
  for (const scenario of discoverAll(roots)) {
    test(scenario.label ?? scenario.name, async ({ page }) => {
      const result = await runScenario({ scenario, page, timeoutMs: SCENARIO_TIMEOUT_MS });
      expect(result.ok, failureMessage(result)).toBe(true);
    });
  }
});
