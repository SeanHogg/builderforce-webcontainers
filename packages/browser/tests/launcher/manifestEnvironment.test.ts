/**
 * An edit is judged against the RUNNING environment (`followManifest`'s `environment`), never the edited manifest's
 * default; and the re-read reports an unreadable or out-of-project manifest as what it is, not as a deletion.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LauncherReport, LaunchInfo, ProjectChange } from '../../src/launcher/protocol.js';
import { followManifest } from '../../src/launcher/page/manifestFollow.js';
import { MANIFEST_DEBOUNCE_MS } from '../../src/launcher/page/manifestWatch.js';

const REL = '.builderforce/builderforce.json';
const web = { runtime: 'node', command: 'npm run dev', port: 5173, role: 'frontend' };
const browser = { target: 'browser', tier: 'non-production' };
const manifestWith = (environments?: Record<string, unknown>, name = 'x') => ({ version: 1, name, services: { web }, ...(environments ? { environments } : {}) });
const edit = (manifest: unknown): ProjectChange => ({ path: REL, content: JSON.stringify(manifest) });

const info = (overrides: Partial<LaunchInfo> = {}): LaunchInfo =>
  ({
    projectId: 'p0123456789abcdef01234567', projectDir: '/p', environment: null, manifestText: '{}', manifestPath: `/p/${REL}`, manifestRel: REL, manifestSource: 'file',
    relayUrl: 'https://r/', previewOriginTemplate: 'https://{key}.x/', dotnet: { bundleUrl: null, reason: 'x' }, plugins: [{ id: 'w', url: '/p/w.js' }], ...overrides,
  }) as unknown as LaunchInfo;

function follow(running: string, initial: unknown, launch: () => Promise<LaunchInfo> = async () => info()) {
  const reports: LauncherReport[] = [];
  const followed = followManifest(info(), initial as never, { client: { launch }, report: (entry) => void reports.push(entry), page: { addEventListener: vi.fn() }, environment: running });
  const listener = vi.fn();
  followed!.watch.subscribe(listener);
  return { followed: followed!, reports, listener };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the running environment', () => {
  it('regression: a new environment above the running one changes the default but the edit is still judged against the running one, and is delivered', () => {
    const { followed, listener } = follow('dev', manifestWith({ dev: browser }));
    const added = manifestWith({ first: browser, dev: browser }, 'added');
    followed.observed(edit(added));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(added);
  });

  it('regression: deleting or renaming the running environment is refused with a diagnostic naming it', () => {
    const { followed, listener, reports } = follow('dev', manifestWith({ dev: browser }));
    followed.observed(edit(manifestWith({ renamed: browser })));
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ kind: 'diagnostics', subject: 'manifest' });
    expect(reports[0]!.text).toContain('The running environment dev is no longer in the manifest');
  });
});

describe('the re-read after the stream opens', () => {
  it('regression: an unreadable manifest is reported as unreadable, not as a deletion', async () => {
    const { followed, listener, reports } = follow('local', manifestWith(), async () => info({ manifestText: null, manifestUnreadable: 'EACCES' }));
    await followed.reread();
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(listener).not.toHaveBeenCalled();
    expect(reports).toHaveLength(1);
    expect(reports[0]!.text).toContain('can no longer be read');
    expect(reports[0]!.text).toContain('EACCES');
    expect(reports[0]!.text).not.toContain('removed');
  });

  it('regression: a manifest that resolves outside the project is reported as such, not as a deletion', async () => {
    const { followed, reports } = follow('local', manifestWith(), async () => info({ manifestText: null, manifestOutside: true }));
    await followed.reread();
    vi.advanceTimersByTime(MANIFEST_DEBOUNCE_MS);
    expect(reports).toHaveLength(1);
    expect(reports[0]!.text).toContain('outside the project');
  });
});

describe('diagnostics wording', () => {
  it('regression: a skipped manifest change says it was too large or outside the project', () => {
    const { followed, reports } = follow('local', manifestWith());
    followed.observed({ path: REL, skipped: true });
    expect(reports[0]!.text).toContain('too large or outside the project');
  });
});
