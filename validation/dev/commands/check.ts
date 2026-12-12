import { failureMessage, runScenario, type ScenarioResult } from '../../lib/scenarioRun';
import type { ConsoleCommand } from '../context';
import { formatTable } from '../format';
import { writeScenarioResults } from '../results';

export const check: ConsoleCommand = {
  summary: 'Run one scenario (or all) to a pass/fail verdict in a fresh page; writes validation/.results/scenarios-<time>.json',
  usage: 'check <name|all>',
  async run(ctx, [target]) {
    if (!target) throw new Error('usage: check <name|all>');
    const { session } = ctx;
    const scenarios = target === 'all' ? session.scenarios : [session.resolve(target)];
    if (scenarios.length === 0) throw new Error('no scenarios to check (pass --scenarios <dir> or set BFWC_SCENARIOS)');
    const results: ScenarioResult[] = [];
    for (const scenario of scenarios) {
      if (ctx.signal?.aborted) break;
      session.print(`[check] ${scenario.name} ...`);
      const page = await session.browser.newPage();
      try {
        results.push(await runScenario({ scenario, page, timeoutMs: ctx.timeoutMs, generation: session.generation || undefined, signal: ctx.signal }));
      } finally {
        await page.close().catch((error) => session.print(`[check] closing the page failed: ${String(error)}`));
      }
    }
    const file = writeScenarioResults(results);
    if (ctx.signal?.aborted || results.some((r) => !r.ok)) ctx.exitCode = 1;
    const table = formatTable(['scenario', 'result', 'seconds', 'services'], results.map((r) => [r.name, r.ok ? 'PASS' : 'FAIL', String(Math.round(r.durationMs / 1000)), r.services.map((s) => `${s.id}:${s.state}`).join(' ')]));
    const failures = results.filter((r) => !r.ok).map(failureMessage);
    return [table, ...failures, `results: ${file}`].join('\n\n');
  },
};
