/**
 * Durable workforce transcripts (WC-G024): each agent's turns go to the recovery store when the manifest asks for it,
 * and come back at the next launch; absent or ephemeral keeps transcripts where they were (the engine's memory).
 */
import { describe, expect, it, vi } from 'vitest';
import {
  createTranscriptPort,
  createWorkforceRuntime,
  transcriptPortFor,
  transcriptsDurable,
  TRANSCRIPT_MAX_TURNS,
  TRANSCRIPT_STORE_ENTRIES,
  type TranscriptTurn,
  type WorkforceEngine,
  type WorkforceHostServices,
  type WorkforceSession,
} from '../../src/agents.js';
import { RECOVERY_STORE_ENTRIES } from '../../src/recovery/persistedRecord.js';
import type { SnapshotStore } from '../../src/snapshotStore.js';

/** A snapshot store that is a map: what survives "a restart" is whatever is still in it. */
function memoryStore(options: { failSave?: boolean } = {}): SnapshotStore & { rows: Map<string, Uint8Array> } {
  const rows = new Map<string, Uint8Array>();
  return {
    rows,
    load: async (key) => rows.get(key),
    save: async (key, zip) => {
      if (options.failSave) return false;
      rows.set(key, zip);
      return true;
    },
    remove: async (key) => void rows.delete(key),
    keys: async () => [...rows.keys()],
  };
}

const turn = (role: TranscriptTurn['role'], content: string, at = 1): TranscriptTurn => ({ role, content, at });

describe('transcriptsDurable', () => {
  it('follows the state policy (resolveStatePolicy): durable by default, off for `none` and for an ephemeral environment', () => {
    expect(transcriptsDurable({ capabilities: { state: { transcripts: 'durable' } } })).toBe(true);
    expect(transcriptsDurable({ capabilities: {} })).toBe(true);
    expect(transcriptsDurable(undefined)).toBe(true);
    expect(transcriptsDurable({ capabilities: { state: { transcripts: 'none' } } })).toBe(false);
    expect(transcriptsDurable({ capabilities: { state: { durability: 'ephemeral' } } })).toBe(false);
  });

  it('builds a port only when the policy keeps transcripts', () => {
    const base = { applicationId: 'app', report: () => undefined, store: memoryStore() };
    expect(transcriptPortFor({ capabilities: { state: { transcripts: 'durable' } } }, base)).toBeDefined();
    expect(transcriptPortFor({ capabilities: {} }, base)).toBeDefined();
    expect(transcriptPortFor({ capabilities: { state: { transcripts: 'none' } } }, base)).toBeUndefined();
    expect(transcriptPortFor({ capabilities: { state: { durability: 'ephemeral' } } }, base)).toBeUndefined();
  });
});

describe('transcripts and checkpoint churn', () => {
  /** An LRU store like the recovery store: past `maxEntries` the least recently saved goes. */
  function lruStore(maxEntries: number): SnapshotStore {
    const inner = memoryStore();
    return {
      ...inner,
      save: async (key, zip) => {
        inner.rows.delete(key);
        inner.rows.set(key, zip);
        for (const stale of [...inner.rows.keys()].slice(0, Math.max(0, inner.rows.size - maxEntries))) inner.rows.delete(stale);
        return true;
      },
    };
  }

  it('regression: transcripts survive checkpoint churn', async () => {
    expect(TRANSCRIPT_STORE_ENTRIES).toBeGreaterThan(RECOVERY_STORE_ENTRIES);
    const recovery = lruStore(RECOVERY_STORE_ENTRIES);
    const transcripts = lruStore(TRANSCRIPT_STORE_ENTRIES); // its own store, as `createTranscriptStore` makes it
    const port = createTranscriptPort({ store: transcripts, applicationId: 'app', report: () => undefined });
    await port.append('lead', turn('user', 'keep me'));
    for (let i = 0; i < RECOVERY_STORE_ENTRIES * 3; i++) await recovery.save(`checkpoint:${i}`, new Uint8Array([i % 256]));
    expect((await recovery.keys()).length).toBe(RECOVERY_STORE_ENTRIES);
    expect(await port.load('lead')).toEqual([turn('user', 'keep me')]);
  });
});

describe('transcript port', () => {
  const open = (store: SnapshotStore, extra: { maxTurns?: number; report?: (subject: string, text: string) => void } = {}) =>
    createTranscriptPort({ store, applicationId: 'app', report: extra.report ?? (() => undefined), ...(extra.maxTurns ? { maxTurns: extra.maxTurns } : {}) });

  it('round-trips an agent\'s turns, oldest first, per agent', async () => {
    const store = memoryStore();
    const port = open(store);
    await port.append('lead', turn('user', 'hello', 1));
    await port.append('lead', turn('assistant', 'hi', 2));
    await port.append('research', turn('tool', 'result', 3));
    expect(await port.load('lead')).toEqual([turn('user', 'hello', 1), turn('assistant', 'hi', 2)]);
    expect(await port.loadAll()).toEqual({ lead: [turn('user', 'hello', 1), turn('assistant', 'hi', 2)], research: [turn('tool', 'result', 3)] });
  });

  it('keeps each application\'s transcripts apart in a shared store', async () => {
    const store = memoryStore();
    await open(store).append('lead', turn('user', 'mine'));
    const other = createTranscriptPort({ store, applicationId: 'other', report: () => undefined });
    expect(await other.loadAll()).toEqual({});
  });

  it('stores turns written without awaiting in order', async () => {
    const port = open(memoryStore());
    void port.append('lead', turn('user', 'a', 1));
    void port.append('lead', turn('user', 'b', 2));
    await port.append('lead', turn('user', 'c', 3));
    expect((await port.load('lead')).map((t) => t.content)).toEqual(['a', 'b', 'c']);
  });

  it('bounds an agent\'s record, dropping the oldest turns', async () => {
    expect(TRANSCRIPT_MAX_TURNS).toBeGreaterThan(2);
    const port = open(memoryStore(), { maxTurns: 2 });
    for (const content of ['a', 'b', 'c']) await port.append('lead', turn('user', content));
    expect((await port.load('lead')).map((t) => t.content)).toEqual(['b', 'c']);
  });

  it('reports a store that refused a turn, and never rejects into the agent\'s loop', async () => {
    const report = vi.fn();
    const port = open(memoryStore({ failSave: true }), { report });
    await expect(port.append('lead', turn('user', 'x'))).resolves.toBeUndefined();
    expect(report).toHaveBeenCalledWith('transcript:lead', expect.stringContaining('was not saved'));
  });

  it('reports a record it cannot read and carries on with none', async () => {
    const store = memoryStore();
    store.rows.set('transcript:app:lead', new Uint8Array([1, 2, 3]));
    const report = vi.fn();
    expect(await open(store, { report }).load('lead')).toEqual([]);
    expect(report).toHaveBeenCalledWith('transcript:lead', expect.stringContaining('could not be read'));
  });
});

describe('transcripts across a restart', () => {
  const fakeSession = (): WorkforceSession => ({
    assign: () => ({ ok: true, assignmentId: 'a' }),
    kickoff: () => ({ ok: true, assignmentId: 'k' }),
    hasAssignments: () => false,
    status: () => ({}),
    checkpoint: async () => undefined,
    stop: async () => undefined,
  });

  const services = (transcripts?: WorkforceHostServices['transcripts']): WorkforceHostServices => ({
    manifest: { agents: { lead: {} } },
    environment: 'env',
    applicationId: 'app',
    environmentPort: () => ({}) as never,
    readText: () => undefined,
    durable: true,
    report: () => undefined,
    ...(transcripts ? { transcripts } : {}),
  });

  it('regression: durable transcripts are restored after a restart', async () => {
    const store = memoryStore();
    const manifest = { capabilities: { state: { transcripts: 'durable' } } };
    const port = (applicationId = 'app') => transcriptPortFor(manifest, { store, applicationId, report: () => undefined })!;

    // First run: the engine writes the conversation through the port it was given.
    const first = createWorkforceRuntime({
      engine: (async (given) => {
        await given.transcripts!.append('lead', turn('user', 'plan the launch', 1));
        await given.transcripts!.append('lead', turn('assistant', 'drafting', 2));
        return { ok: true, session: fakeSession() };
      }) as WorkforceEngine<WorkforceSession>,
      services: () => services(port()),
    });
    await first.launch();
    await first.stop('reload');

    // A restart: a new runtime and a new port over the same store; the engine is handed what was saved.
    let seen: WorkforceHostServices['restoredTranscripts'];
    const second = createWorkforceRuntime({
      engine: (async (given) => {
        seen = given.restoredTranscripts;
        return { ok: true, session: fakeSession() };
      }) as WorkforceEngine<WorkforceSession>,
      services: () => services(port()),
    });
    await second.launch();
    expect(seen).toEqual({ lead: [turn('user', 'plan the launch', 1), turn('assistant', 'drafting', 2)] });
  });

  it('keeps today\'s behaviour without a transcript port: the engine gets the services as they were', async () => {
    const given = services();
    let received: WorkforceHostServices | undefined;
    const runtime = createWorkforceRuntime({
      engine: (async (s) => {
        received = s;
        return { ok: true, session: fakeSession() };
      }) as WorkforceEngine<WorkforceSession>,
      services: () => given,
    });
    await runtime.launch();
    expect(received).toBe(given);
    expect(received?.restoredTranscripts).toBeUndefined();
  });
});
