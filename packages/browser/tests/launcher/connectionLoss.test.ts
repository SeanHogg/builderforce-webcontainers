// @vitest-environment jsdom
/**
 * A page reload restarts the launch (and says so); losing the launcher server shows ONE clear error state in the
 * header, the issues panel and the loading panel.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LAUNCHER_LABELS as labels } from '../../src/launcher/labels.js';
import { isConnectionLost, showConnectionLost } from '../../src/launcher/page/connectionLoss.js';
import { createLaunchClient, type ChangeHandlers } from '../../src/launcher/page/launchConfig.js';
import { LAUNCH_MARKER_KEY, markLaunchStarted } from '../../src/launcher/page/launchSession.js';
import { createLauncherView } from '../../src/launcher/page/view/launcherView.js';

const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345';

afterEach(() => {
  sessionStorage.clear();
  document.body.replaceChildren();
});

describe('markLaunchStarted', () => {
  it('regression: the first load of a launch is not a reload; the second load in the same tab is', () => {
    const store = () => sessionStorage;
    expect(markLaunchStarted(TOKEN, store)).toBe(false);
    expect(markLaunchStarted(TOKEN, store)).toBe(true);
  });
  it('a different launch token in the same tab is a first load', () => {
    const store = () => sessionStorage;
    markLaunchStarted(TOKEN, store);
    expect(markLaunchStarted(`${TOKEN}-other`, store)).toBe(false);
  });
  it('stores a hash, never the token', () => {
    markLaunchStarted(TOKEN, () => sessionStorage);
    expect(sessionStorage.getItem(LAUNCH_MARKER_KEY)).not.toContain(TOKEN);
  });
  it('a blocked or missing storage means no note, and no failure', () => {
    expect(markLaunchStarted(TOKEN, () => undefined)).toBe(false);
    expect(
      markLaunchStarted(TOKEN, () => ({
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => undefined,
      })),
    ).toBe(false);
  });
});

describe('connection loss', () => {
  it('a request that never got an answer (TypeError) is a lost connection; an HTTP status is not', () => {
    expect(isConnectionLost(new TypeError('Failed to fetch'))).toBe(true);
    expect(isConnectionLost(new Error('/__bf/launch answered 500'))).toBe(false);
  });

  it('regression: showConnectionLost uses the existing error states: header, issues summary, and ends the loading panel', () => {
    const view = createLauncherView(document.body, labels, { restart: vi.fn(), showLogs: vi.fn() });
    const loading = { stop: vi.fn() };
    showConnectionLost(view, labels, loading as never);
    expect(loading.stop).toHaveBeenCalledWith('lost');
    const status = document.querySelector<HTMLElement>('.bf-status')!;
    expect(status.textContent).toBe(labels.connectionLost);
    expect(status.dataset.tone).toBe('error');
    expect(document.body.textContent).toContain(labels.connectionLost);
    expect(labels.connectionLost).toBe('Lost the connection to the launcher. Is bfwc-launch still running? Reload once it is.');
  });

  function handlers() {
    return { change: vi.fn(), error: vi.fn(), connected: vi.fn(), lost: vi.fn() } satisfies ChangeHandlers;
  }
  const streamOf = (chunks: string[]) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
          controller.close();
        },
      }),
      { status: 200 },
    );

  it('regression: a change stream that cannot be reached reports the loss once', async () => {
    const client = createLaunchClient(TOKEN, () => Promise.reject(new TypeError('Failed to fetch')));
    const h = handlers();
    await client.followChanges(h, new AbortController().signal);
    expect(h.error).toHaveBeenCalledTimes(1);
    expect(h.lost).toHaveBeenCalledTimes(1);
  });

  it('regression: a change stream that ends (the server went away) reports the loss', async () => {
    const client = createLaunchClient(TOKEN, () => Promise.resolve(streamOf([': hi\n\n'])));
    const h = handlers();
    await client.followChanges(h, new AbortController().signal);
    expect(h.connected).toHaveBeenCalled();
    expect(h.lost).toHaveBeenCalledTimes(1);
  });

  it('a refusal (an HTTP status) is an error but not a lost connection; an abort reports nothing', async () => {
    const refused = createLaunchClient(TOKEN, () => Promise.resolve(new Response('no', { status: 401 })));
    const h = handlers();
    await refused.followChanges(h, new AbortController().signal);
    expect(h.error).toHaveBeenCalledTimes(1);
    expect(h.lost).not.toHaveBeenCalled();
    const abort = new AbortController();
    abort.abort();
    const aborted = createLaunchClient(TOKEN, () => Promise.reject(new TypeError('aborted')));
    const a = handlers();
    await aborted.followChanges(a, abort.signal);
    expect(a.error).not.toHaveBeenCalled();
    expect(a.lost).not.toHaveBeenCalled();
  });

  it('regression: a files stream or launch.json that cannot be reached rejects with a connection error', async () => {
    const client = createLaunchClient(TOKEN, () => Promise.reject(new TypeError('Failed to fetch')));
    await expect(client.files()).rejects.toSatisfy(isConnectionLost);
    await expect(client.launch()).rejects.toSatisfy(isConnectionLost);
  });
});
