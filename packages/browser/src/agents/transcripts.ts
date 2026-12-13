/**
 * Workforce transcripts (`capabilities.state.transcripts: durable`): each agent's conversation turns, written to the runtime's
 * durable storage and read back when the workforce launches again, so a saved agent conversation survives a reload.
 *
 * Same MECHANISM as the checkpoints (the `SnapshotStore` + `saveRecord`/`loadRecord` records), but its own STORE instance
 * (`createTranscriptStore`, database `bfwc-transcripts`, {@link TRANSCRIPT_STORE_ENTRIES} records), by decision: the recovery
 * store is an LRU capped at 64 entries shared with every checkpoint, so checkpoint churn would evict saved conversations.
 * A separate database keeps them out of that eviction; the per-agent {@link TRANSCRIPT_MAX_TURNS} bound still limits growth.
 *
 * One record per agent under `transcript:<applicationId>:<agentId>`, bounded to {@link TRANSCRIPT_MAX_TURNS} turns (the oldest go).
 * Writes of one agent are serialised, and a store that refuses one is reported (never thrown into the agent's loop).
 */
import { PERSISTED_FORMAT_VERSION, resolveStatePolicy } from '@seanhogg/builderforce-webcontainers-core';
import type { AppManifest } from '@seanhogg/builderforce-webcontainers-core/manifest';
import { createSnapshotStore, type SnapshotStore } from '../snapshotStore.js';
import { identityRedact, loadRecord, saveRecord, type PersistedRecord, type Redact } from '../recovery/persistedRecord.js';

/** Turns kept per agent: a long-lived agent's record stays bounded. */
export const TRANSCRIPT_MAX_TURNS = 500;

export interface TranscriptTurn {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** Epoch ms. */
  at: number;
  /** The tool a `tool` turn answers. */
  toolName?: string;
}

/** The port the workforce engine writes conversation turns to (and the runtime restores them from). */
export interface TranscriptPort {
  /** Persist `turn` as `agentId`'s newest. Never rejects: a failure is reported through the port's `report`. */
  append(agentId: string, turn: TranscriptTurn): Promise<void>;
  /** The saved turns of one agent, oldest first (empty when none, or when the record could not be read: reported). */
  load(agentId: string): Promise<TranscriptTurn[]>;
  /** Every agent's saved turns. */
  loadAll(): Promise<Record<string, TranscriptTurn[]>>;
}

interface TranscriptRecord extends PersistedRecord {
  agentId: string;
  turns: TranscriptTurn[];
}

export interface TranscriptPortOptions {
  store: SnapshotStore;
  applicationId: string;
  redact?: Redact;
  maxTurns?: number;
  /** A write or read that failed: the person must hear it. */
  report(subject: string, text: string): void;
}

/** Whether the environment keeps transcripts: the manifest's ONE state policy (`resolveStatePolicy`: absent is `durable`, `ephemeral` environments keep none). */
export function transcriptsDurable(manifest: { capabilities?: Record<string, unknown> } | undefined): boolean {
  return resolveStatePolicy(manifest as Pick<AppManifest, 'capabilities'> | undefined).transcripts === 'durable';
}

/** Records kept in the transcript store: one per agent, far above any workforce. */
export const TRANSCRIPT_STORE_ENTRIES = 1024;

/** The default transcript store: its own database, so checkpoint churn (the recovery store's 64-entry LRU) can never evict a conversation. */
export const createTranscriptStore = (): SnapshotStore => createSnapshotStore({ name: 'bfwc-transcripts', maxEntries: TRANSCRIPT_STORE_ENTRIES });

const prefixOf = (applicationId: string) => `transcript:${applicationId}:`;

const isTurn = (value: unknown): value is TranscriptTurn => {
  if (typeof value !== 'object' || value === null) return false;
  const turn = value as Record<string, unknown>;
  return ['system', 'user', 'assistant', 'tool'].includes(turn.role as string) && typeof turn.content === 'string' && typeof turn.at === 'number' && (turn.toolName === undefined || typeof turn.toolName === 'string');
};

export function createTranscriptPort(options: TranscriptPortOptions): TranscriptPort {
  const { store, applicationId, report } = options;
  const redact = options.redact ?? identityRedact;
  const maxTurns = options.maxTurns ?? TRANSCRIPT_MAX_TURNS;
  const prefix = prefixOf(applicationId);
  const keyOf = (agentId: string) => `${prefix}${agentId}`;
  /** The tail of each agent's write chain: a turn is stored after the one before it. */
  const chains = new Map<string, Promise<void>>();

  async function read(agentId: string): Promise<TranscriptTurn[]> {
    try {
      const saved = await loadRecord<TranscriptRecord>(store, keyOf(agentId));
      return saved && Array.isArray(saved.record.turns) ? saved.record.turns.filter(isTurn) : [];
    } catch (error) {
      report(`transcript:${agentId}`, `The saved conversation of agent "${agentId}" could not be read: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  }

  async function write(agentId: string, turn: TranscriptTurn): Promise<void> {
    try {
      const turns = [...(await read(agentId)), turn].slice(-maxTurns);
      const record: TranscriptRecord = { formatVersion: PERSISTED_FORMAT_VERSION, agentId, turns };
      await saveRecord(store, keyOf(agentId), record, [], redact);
    } catch (error) {
      report(`transcript:${agentId}`, `A turn of agent "${agentId}" was not saved: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function load(agentId: string): Promise<TranscriptTurn[]> {
    await chains.get(agentId); // a turn still being written is part of what is read
    return read(agentId);
  }

  return {
    append(agentId, turn) {
      const next = (chains.get(agentId) ?? Promise.resolve()).then(() => write(agentId, turn));
      chains.set(agentId, next);
      return next;
    },
    load,
    async loadAll() {
      let keys: string[];
      try {
        keys = await store.keys();
      } catch (error) {
        report('transcripts', `The saved conversations could not be listed: ${error instanceof Error ? error.message : String(error)}`);
        return {};
      }
      const agents = keys.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length));
      const entries = await Promise.all(agents.map(async (agentId) => [agentId, await load(agentId)] as const));
      return Object.fromEntries(entries.filter(([, turns]) => turns.length > 0));
    },
  };
}

/**
 * The transcript port for a launch: present only when the state policy keeps transcripts (otherwise they stay as they were:
 * the engine's own, in memory). The store defaults to {@link createTranscriptStore}.
 */
export function transcriptPortFor(
  manifest: { capabilities?: Record<string, unknown> } | undefined,
  options: Omit<TranscriptPortOptions, 'store'> & { store?: SnapshotStore | undefined },
): TranscriptPort | undefined {
  return transcriptsDurable(manifest) ? createTranscriptPort({ ...options, store: options.store ?? createTranscriptStore() }) : undefined;
}
