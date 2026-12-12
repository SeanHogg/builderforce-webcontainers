// Entry of `pnpm dev` (bundled and started by validation/dev.mjs): discover scenarios, own one Chromium, then either run
// the command given on the line once and exit (0 = pass, 1 = fail) or read commands from a prompt.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { CHROMIUM_ARGS } from '../lib/browserArgs';
import { createCaTrust } from '../lib/caTrust';
import { openExternal } from '../lib/openExternal';
import { VALIDATION_DIR } from '../lib/paths.mjs';
import { discoverAll, scenarioRoots } from '../lib/scenarios';
import { parseDevArgs } from './args';
import { commands } from './commands';
import type { ConsoleContext } from './context';
import { dispatch } from './dispatch';
import { createConfirm } from './confirm';
import { createInterrupt } from './interrupt';
import { Session } from './session';

const out = (text: string) => console.log(text);

function runBuild(extraArgs: readonly string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(VALIDATION_DIR, 'scripts', 'build.mjs'), ...extraArgs], { stdio: 'inherit' });
    child.once('error', (error) => (console.error(`[dev] could not run the build: ${error.message}`), resolve(1)));
    child.once('exit', (code) => resolve(code ?? 1));
  });
}

async function main(): Promise<number> {
  const args = parseDevArgs(process.argv.slice(2));
  if (typeof args === 'string') return (console.error(args), 2);
  const oneShot = args.command.length > 0;
  // Ctrl+C during a one-shot run aborts the in-flight scenario (see interrupt.ts). Registered BEFORE discovery and the browser
  // launch, so an early Ctrl+C is ours too.
  const interrupt = oneShot
    ? createInterrupt({ onSignal: (handler) => void (['SIGINT', 'SIGTERM', 'SIGHUP'] as const).forEach((name) => process.on(name, handler)), exit: (code) => process.exit(code), log: console.error })
    : undefined;
  const roots = scenarioRoots(process.env, args.scenarioFlags);
  const scenarios = discoverAll(roots);

  // The runtime lives in the browser, so the console owns it. Headed to watch a launch; headless for a one-shot run. In a one-shot
  // run Playwright must not handle the signals itself (its handler exits 130 before our abort unwinds); in the interactive
  // console our handlers own them too.
  const browser = await chromium.launch({ headless: oneShot, args: CHROMIUM_ARGS, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  // One context per page, closed with it, so a launch's origin storage never leaks into the next.
  const newPage = async () => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    return { goto: (url: string) => page.goto(url), close: () => context.close() };
  };
  const session = new Session(scenarios, { newPage, close: () => browser.close() }, out, { ca: args.throwawayCa ? 'throwaway' : 'persistent' });
  let quitting = false;
  const ctx: ConsoleContext = {
    session,
    table: commands,
    write: (text) => void process.stdout.write(text),
    clearHistory: () => {},
    // Replaced by the interactive prompt below (its readline is the only one); a one-shot run has nobody to ask.
    confirm: async () => false,
    caTrust: createCaTrust(),
    openExternal,
    build: runBuild,
    quit: () => void (quitting = true),
    timeoutMs: Number(process.env.BFWC_SCENARIO_TIMEOUT_MS ?? 600_000),
    signal: interrupt?.signal,
    exitCode: 0,
  };
  const handle = async (line: string) => {
    const outcome = await dispatch(commands, ctx, line);
    if (outcome.kind === 'unknown' || outcome.kind === 'failed') {
      console.error(outcome.message);
      if (oneShot) ctx.exitCode = 1;
    } else if (outcome.kind === 'ran' && outcome.output) out(outcome.output);
  };

  try {
    if (oneShot) {
      await handle(args.command.join(' '));
    } else {
      out(`${scenarios.length} scenario(s) from ${roots.length ? roots.join(', ') : '(none: pass --scenarios <dir>)'}. Type /help.`);
      const rl = createInterface({ input: process.stdin, output: process.stdout, prompt: 'bfwc> ' });
      // Relies on readline's LIVE `history` array (the same object the prompt's up-arrow reads), so emptying it in place forgets the lines.
      ctx.clearHistory = () => void (rl.history.length = 0);
      ctx.confirm = createConfirm(rl, () => ctx.signal);
      // Playwright no longer handles signals, so these are ours: while a command runs the first one interrupts that command (the
      // console stays open, see interrupt.ts); at the idle prompt it closes the console.
      let interruptCommand: (() => void) | undefined;
      const onSignal = () => (interruptCommand ? interruptCommand() : rl.close());
      rl.on('SIGINT', onSignal);
      for (const name of ['SIGTERM', 'SIGHUP'] as const) process.on(name, onSignal);
      rl.prompt();
      for await (const line of rl) {
        const run = createInterrupt({ onSignal: (handler) => void (interruptCommand = handler), exit: (code) => process.exit(code), log: console.error });
        ctx.signal = run.signal;
        try {
          await handle(line);
        } finally {
          interruptCommand = undefined;
          ctx.signal = undefined;
        }
        if (quitting) break;
        rl.prompt();
      }
      rl.close();
    }
  } finally {
    await session.shutdown().catch((error) => console.error(`[dev] shutdown: ${error instanceof Error ? error.message : String(error)}`));
  }
  return interrupt ? interrupt.exitCodeFor(ctx.exitCode) : ctx.exitCode;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    process.exit(1);
  },
);
