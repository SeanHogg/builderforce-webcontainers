// The console's state: the discovered scenarios, the one browser, and the one active launcher (with its page and its
// state-change stream). Command handlers talk to this, never to the launcher module directly.
import { existsSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { closestNames } from '../lib/closestNames';
import { startLocalLauncher, type EnvironmentControl, type StartedLauncher } from '../lib/localLauncher';
import type { Scenario } from '../lib/scenarios';

/** What the console needs of a Playwright browser. */
interface BrowserLike {
  newPage(): Promise<{ goto(url: string): Promise<unknown>; close(): Promise<void> }>;
  close(): Promise<void>;
}

interface Active {
  scenario: Scenario;
  started: StartedLauncher;
  page: { goto(url: string): Promise<unknown>; close(): Promise<void> };
  stopWatching(): void;
}

export class Session {
  active: Active | null = null;
  /** Bumped by `rebuild`: the launcher module is then imported fresh (see cacheBustHooks.mjs). */
  generation = 0;

  constructor(
    readonly scenarios: Scenario[],
    readonly browser: BrowserLike,
    readonly print: (line: string) => void,
    deps: {
      /** Injectable for tests; the console uses the real local launcher. */
      startLauncher?: typeof startLocalLauncher;
      /** The CA launches use: the user's persistent one (default; trustable by a normal browser) or a throwaway one (`--throwaway-ca`). */
      ca?: 'persistent' | 'throwaway';
    } = {},
  ) {
    this.startLauncher = deps.startLauncher ?? startLocalLauncher;
    this.ca = deps.ca ?? 'persistent';
  }

  private readonly startLauncher: typeof startLocalLauncher;
  readonly ca: 'persistent' | 'throwaway';

  /** A scenario by name, or an ad hoc one for an existing folder path. */
  resolve(nameOrPath: string, environment?: string): Scenario {
    const named = this.scenarios.find((s) => s.name === nameOrPath);
    const base = named ?? this.adHoc(nameOrPath);
    return environment ? { ...base, environment } : base;
  }

  private adHoc(path: string): Scenario {
    const dir = resolve(path);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new Error(`"${path}" is neither a scenario name (see "list") nor a folder${this.suggestion(path)}`);
    return { name: basename(dir), dir };
  }

  /** The tail of an unknown-name error: the closest scenario names, or how to load scenarios when there are none. */
  private suggestion(input: string): string {
    if (this.scenarios.length === 0) return '. No scenarios are loaded: run `pnpm kits:dev` in Builderforce.ai/packages/ide-templates, or start the console with --scenarios <dir>';
    const near = closestNames(input, this.scenarios.map((s) => s.name));
    return near.length ? `. Did you mean ${near.map((n) => `"${n}"`).join(', ')}?` : '';
  }

  /** The active environment control, or a thrown "nothing launched" error. */
  get environment(): EnvironmentControl {
    if (!this.active) throw new Error('nothing is launched: use "launch <name|path>" first');
    return this.active.started.launcher.environment;
  }

  async launch(scenario: Scenario): Promise<string> {
    await this.closeActive();
    let active: Active;
    const started = await this.startLauncher({ projectDir: scenario.dir, environment: scenario.environment, ca: this.ca, generation: this.generation || undefined });
    let page: Active['page'] | undefined;
    try {
      page = await this.browser.newPage();
      const stopWatching = this.watch(scenario.name, started.launcher.environment);
      active = { scenario, started, page, stopWatching };
      this.active = active;
    } catch (error) {
      // The launcher (and the page, if it opened) is running but never became the active one: nothing else would ever close it.
      await page?.close().catch((closeError) => this.print(`[console] closing the page failed: ${String(closeError)}`));
      await started.close().catch((closeError) => this.print(`[console] closing the launcher failed: ${String(closeError)}`));
      throw error;
    }
    await active.page.goto(started.launcher.url);
    return started.launcher.url;
  }

  /** One line per service state change. */
  private watch(name: string, environment: EnvironmentControl): () => void {
    const last = new Map<string, string>();
    return environment.onChange(() => {
      for (const s of environment.view()?.services ?? []) {
        const detail = s.lastError ? `${s.lastError.phase}: ${s.lastError.message}` : '';
        const key = `${s.state}|${detail}`;
        if (last.get(s.id) === key) continue;
        last.set(s.id, key);
        this.print(`[${name}] ${s.id} ${s.state}${s.state === 'failed' && detail ? `: ${detail}` : ''}`);
      }
    });
  }

  async closeActive(): Promise<void> {
    const active = this.active;
    this.active = null;
    if (!active) return;
    active.stopWatching();
    await active.page.close().catch((error) => this.print(`[console] closing the page failed: ${String(error)}`));
    await active.started.close().catch((error) => this.print(`[console] closing the launcher failed: ${String(error)}`));
  }

  /** Reload the (rebuilt) launcher module and start the active scenario again; returns its URL, or null when none was active. */
  async relaunch(): Promise<string | null> {
    this.generation += 1;
    const scenario = this.active?.scenario;
    if (!scenario) return null;
    return this.launch(scenario);
  }

  async shutdown(): Promise<void> {
    await this.closeActive();
    await this.browser.close();
  }
}
