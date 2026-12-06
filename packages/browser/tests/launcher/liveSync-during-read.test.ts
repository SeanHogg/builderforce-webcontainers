/** The change stream is followed from before the project is read, so an edit made during the read is not lost. */
import { describe, expect, it, vi } from 'vitest';
import type { ProjectChange } from '../../src/launcher/protocol.js';
import { createLaunchClient, type ChangeHandlers } from '../../src/launcher/page/launchConfig.js';
import { CONNECT_TIMEOUT_MS, followLiveSync } from '../../src/launcher/page/liveSync.js';

function memoryFs() {
  const files = new Map<string, string | Uint8Array>();
  return {
    files,
    writeFile: (path: string, contents: string | Uint8Array) => void files.set(path, contents),
    rm: (path: string) => void files.delete(path),
    exists: (path: string) => files.has(path),
  };
}

/** A client whose stream the test drives: `open()` connects it, `send()` streams a change, `end()` closes it. */
function drivenClient() {
  let handlers: ChangeHandlers | undefined;
  let finish!: () => void;
  let abort: AbortSignal | undefined;
  const client = {
    followChanges: vi.fn((given: ChangeHandlers, signal: AbortSignal) => {
      handlers = given;
      abort = signal;
      return new Promise<void>((resolve) => (finish = resolve));
    }),
  };
  return {
    client: client as never,
    signal: () => abort,
    open: () => handlers!.connected?.(),
    fail: (message: string) => handlers!.error(message),
    send: (change: ProjectChange) => handlers!.change(change),
    end: () => finish(),
  };
}

describe('followLiveSync', () => {
  it('regression: a file changed while the project is read reaches the runtime once its files are written', async () => {
    const stream = drivenClient();
    const sync = followLiveSync(stream.client, { skipped: () => undefined, error: () => undefined });
    stream.open();
    await sync.connected;
    // The read runs; meanwhile the developer saves a file the read had already passed.
    stream.send({ path: 'api/src/gates.ts', content: 'export const b = 2;' });
    const fs = memoryFs();
    fs.writeFile('/api/src/gates.ts', 'export const a = 1;'); // the snapshot, written by the boot
    sync.attach(fs);
    expect(fs.files.get('/api/src/gates.ts')).toBe('export const b = 2;');
    stream.send({ path: 'api/src/later.ts', content: 'later' });
    expect(fs.files.get('/api/src/later.ts')).toBe('later');
    sync.stop();
  });

  it('holds changes in order and applies each once', () => {
    const stream = drivenClient();
    const sync = followLiveSync(stream.client, { skipped: () => undefined, error: () => undefined });
    stream.send({ path: 'a.txt', content: '1' });
    stream.send({ path: 'a.txt', content: '2' });
    stream.send({ path: 'b.txt', content: 'b' });
    stream.send({ path: 'b.txt', deleted: true });
    const fs = memoryFs();
    const writes: string[] = [];
    const recording = { ...fs, writeFile: (path: string, contents: string | Uint8Array) => (writes.push(`${path}=${String(contents)}`), fs.writeFile(path, contents)) };
    sync.attach(recording);
    sync.attach(recording); // nothing is held any more
    // Coalesced per path (see the regression test below): a.txt keeps only its last write, b.txt only its delete.
    expect(writes).toEqual(['/a.txt=2']);
    expect(fs.exists('/b.txt')).toBe(false);
    sync.stop();
  });

  it('regression: changes held during the read are coalesced to the last state per path', () => {
    const stream = drivenClient();
    const sync = followLiveSync(stream.client, { skipped: () => undefined, error: () => undefined });
    stream.send({ path: 'a.txt', content: '1' });
    stream.send({ path: 'b.txt', content: 'b1' });
    stream.send({ path: 'a.txt', content: '2' });
    stream.send({ path: 'a.txt', content: '3' });
    stream.send({ path: 'c.txt', content: 'c1' });
    stream.send({ path: 'c.txt', deleted: true });
    stream.send({ path: 'c.txt', content: 'c2' }); // deleted, then recreated: the final state is the file
    const fs = memoryFs();
    const calls: string[] = [];
    const recording = {
      writeFile: (path: string, contents: string | Uint8Array) => (calls.push(`write ${path}=${String(contents)}`), fs.writeFile(path, contents)),
      rm: (path: string) => (calls.push(`rm ${path}`), fs.rm(path)),
      exists: fs.exists,
    };
    sync.attach(recording);
    // One application per path, in order of each path's final change: b, a, c.
    expect(calls).toEqual(['write /b.txt=b1', 'write /a.txt=3', 'write /c.txt=c2']);
    expect(fs.files.get('/a.txt')).toBe('3');
    sync.stop();
  });

  it('a stream that fails before it opens does not hold the read back, and its error is reported', async () => {
    const stream = drivenClient();
    const errors: string[] = [];
    const sync = followLiveSync(stream.client, { skipped: () => undefined, error: (message) => errors.push(message) });
    stream.fail('The change stream ended.');
    stream.end();
    await expect(sync.connected).resolves.toBeUndefined();
    expect(errors).toEqual(['The change stream ended.']);
  });

  it('a stream error mid-read still applies the buffer on attach', async () => {
    const stream = drivenClient();
    const errors: string[] = [];
    const sync = followLiveSync(stream.client, { skipped: () => undefined, error: (message) => errors.push(message) });
    stream.open();
    stream.send({ path: 'a.txt', content: 'held' });
    stream.fail('socket reset');
    stream.end();
    await sync.connected;
    const fs = memoryFs();
    sync.attach(fs);
    expect(fs.files.get('/a.txt')).toBe('held');
    expect(errors).toEqual(['socket reset']);
  });

  it('a followChanges that rejects is reported, releases the read and leaves no unhandled rejection', async () => {
    const errors: string[] = [];
    const client = { followChanges: vi.fn(() => Promise.reject(new Error('boom'))) };
    const sync = followLiveSync(client as never, { skipped: () => undefined, error: (message) => errors.push(message) });
    await expect(sync.connected).resolves.toBeUndefined();
    expect(errors).toEqual(['boom']);
  });

  it('stop after the stream opened aborts it and keeps connected settled', async () => {
    const stream = drivenClient();
    const sync = followLiveSync(stream.client, { skipped: () => undefined, error: () => undefined });
    stream.open();
    await sync.connected;
    sync.stop();
    expect(stream.signal()?.aborted).toBe(true);
    await expect(sync.connected).resolves.toBeUndefined();
  });

  it('a stream that never opens releases the read after the connect timeout and reports a warning', async () => {
    vi.useFakeTimers();
    try {
      const stream = drivenClient();
      const errors: string[] = [];
      const sync = followLiveSync(stream.client, { skipped: () => undefined, error: (message) => errors.push(message) });
      let released = false;
      void sync.connected.then(() => (released = true));
      await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS - 1);
      expect(released).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(released).toBe(true);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatch(/did not open within 10s/);
      sync.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a stream that opens in time reports no timeout', async () => {
    vi.useFakeTimers();
    try {
      const stream = drivenClient();
      const errors: string[] = [];
      const sync = followLiveSync(stream.client, { skipped: () => undefined, error: (message) => errors.push(message) });
      stream.open();
      await sync.connected;
      await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS * 2);
      expect(errors).toEqual([]);
      sync.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stop releases a read still waiting for the stream', async () => {
    const stream = drivenClient();
    const sync = followLiveSync(stream.client, { skipped: () => undefined, error: () => undefined });
    sync.stop();
    await expect(sync.connected).resolves.toBeUndefined();
  });
});

describe('createLaunchClient followChanges', () => {
  it('regression: tells its caller when the change stream is open, before any change', async () => {
    const order: string[] = [];
    const fetchImpl = vi.fn(async () => new Response(new Blob(['data: {"path":"a.txt","content":"A"}\n\n']).stream(), { status: 200 }));
    const client = createLaunchClient('tok-tok-tok-tok-tok', fetchImpl);
    await client.followChanges({ connected: () => order.push('connected'), change: (change) => order.push(change.path), error: () => undefined }, new AbortController().signal);
    expect(order).toEqual(['connected', 'a.txt']);
  });

  it('a refused stream is never reported as open', async () => {
    const connected = vi.fn();
    const errors: string[] = [];
    const client = createLaunchClient('tok-tok-tok-tok-tok', async () => new Response('no', { status: 403 }));
    await client.followChanges({ connected, change: () => undefined, error: (message) => errors.push(message) }, new AbortController().signal);
    expect(connected).not.toHaveBeenCalled();
    expect(errors[0]).toMatch(/403/);
  });
});
