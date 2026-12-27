/**
 * Snapshots for new processes, cheap to hand over and reused across spawns.
 *
 * A snapshot is the cached pack (an index plus contents, held as the owner chose: one ArrayBuffer by default; see pack.ts and packContents.ts) taken at some
 * journal sequence plus the journal ops since then. The journal starts with the
 * first snapshot (nothing is pinned before anyone asks for one) and is bounded
 * by what a snapshot may carry: more than `maxDeltaOps` ops, or more content
 * than max(1 MB, `maxDeltaRatio` of the pack), and it drops them — the next
 * snapshot moves to a new pack instead. So spawning N processes without an edit
 * in between builds one pack, and an edit costs one small op, not a new copy of
 * the project. The new pack EXTENDS the held one when the holder can (packAppend.ts):
 * unchanged files keep their place in the old contents, only changed files' bytes
 * are added; a whole pack is built again (compaction) when too much of the old
 * contents is dead.
 *
 * A process mounts a snapshot into its own file system: the pack's index is
 * seeded (contents read on first open), then the ops replayed in order — the
 * same replay that keeps a running process in sync. A process host may mount a
 * snapshot into a Worker ahead of time (a warm worker) and later start it with
 * only the `delta` since then.
 */
import type { VirtualFileSystem } from '../vfs.js';
import { VfsJournal, applyOps, type VfsOp } from './journal.js';
import { packFileSystem } from './pack.js';
import { MAX_PACK_CONTENTS } from './packFormat.js';
import { PackReader } from './packReader.js';
import { bufferAppender, bufferHolder, noContentsOpener, type HeldPack, type PackAppender, type PackContentsOpener, type PackHolder, type PackPartsAppender, type PackPartsHolder } from './packContents.js';
import { appendParts, packListedParts } from './packParts.js';
import { buildAppend, planAppend, versionsOf, type HeldState } from './packAppend.js';

/** What a new process starts from: the pack and the changes made after it. */
export interface VfsSnapshot {
  /** The whole pack, or — when `contents` is set — only its index (the contents are the holder's handle; see packContents.ts). */
  pack: ArrayBuffer;
  /** The host's opaque handle to the pack's file contents (a Blob in the browser), shared by every snapshot of this pack. */
  contents?: unknown;
  ops: VfsOp[];
  /** The journal sequence a mirror is current at once it mounted this. */
  seq: number;
}

/** What a process that already mounted a snapshot (a warm worker) starts from: only the ops since. */
export interface VfsDelta {
  pack?: undefined;
  ops: VfsOp[];
}

export interface SnapshotOptions {
  /** Move to a new pack once more ops than this accumulated after the current one. Default 65536. */
  maxDeltaOps?: number;
  /** ...or once their contents exceed this share of the pack's size (never below 1 MB). Default 0.25. */
  maxDeltaRatio?: number;
  /** How a built pack is held (what a snapshot carries). Default: one ArrayBuffer. */
  holder?: PackHolder;
  /**
   * How a held pack is extended with only what changed (no second copy of the project). Default: the
   * ArrayBuffer appender when no `holder` is given; a custom `holder` without an `appender` always rebuilds whole.
   */
  appender?: PackAppender;
  /**
   * Preferred over `holder`: the pack is handed over file by file (packParts.ts), never as one buffer, so a large
   * project needs no project-sized allocation. For a host that copies the contents elsewhere anyway (the browser).
   */
  partsHolder?: PackPartsHolder;
  /** Extends packs built with `partsHolder`. Without this partner a parts holder always rebuilds. */
  partsAppender?: PackPartsAppender;
  /** Dead bytes (replaced or removed files left in the contents) tolerated before a whole pack is built instead. Default 8 MiB, */
  minCompactBytes?: number;
  /** ...and only when they also exceed this share of the contents. Default 0.5. */
  maxDeadRatio?: number;
}

const MIN_DELTA_BYTES = 1024 * 1024;

/**
 * Ops are cheap to replay: the byte rule (not the op count) is what bounds a journal's memory and a spawn's
 * replay. 65,536 covers a build step that writes tens of thousands of small files (a 2,000-file generator, a
 * dependency install) between two spawns, while a journal of path-sized ops stays within a few MB.
 */
const DEFAULT_MAX_DELTA_OPS = 65536;

/** Below this much dead contents, carrying them is cheaper than copying the live project into a fresh pack. */
const DEFAULT_MIN_COMPACT_BYTES = 8 * 1024 * 1024;

/** More than half of the contents dead means the pack holds more garbage than project: build it fresh. */
const DEFAULT_MAX_DEAD_RATIO = 0.5;

export class VfsSnapshots {
  private journal?: VfsJournal;
  private current?: HeldState & { seq: number };
  private readonly holder: PackHolder;
  private readonly appender: PackAppender | undefined;
  private readonly partsHolder: PackPartsHolder | undefined;
  private readonly partsAppender: PackPartsAppender | undefined;
  private readonly maxDeltaOps: number;
  private readonly maxDeltaRatio: number;
  private readonly minCompactBytes: number;
  private readonly maxDeadRatio: number;
  private disposed = false;
  /** Whole packs built so far (the first, and each compaction): the project copied in full. */
  builds = 0;
  /** Packs extended with only what changed since the previous one: no second copy of the project. */
  appends = 0;

  constructor(private readonly fs: VirtualFileSystem, options: SnapshotOptions = {}) {
    this.maxDeltaOps = options.maxDeltaOps ?? DEFAULT_MAX_DELTA_OPS;
    this.maxDeltaRatio = options.maxDeltaRatio ?? 0.25;
    this.holder = options.holder ?? bufferHolder;
    this.partsHolder = options.partsHolder;
    this.partsAppender = this.partsHolder ? options.partsAppender : undefined;
    this.appender = this.partsHolder ? undefined : options.appender ?? (options.holder ? undefined : bufferAppender);
    this.minCompactBytes = options.minCompactBytes ?? DEFAULT_MIN_COMPACT_BYTES;
    this.maxDeadRatio = options.maxDeadRatio ?? DEFAULT_MAX_DEAD_RATIO;
  }

  /** Content held by the journal (string length for text): what snapshots pin beyond the pack. */
  get journalBytes(): number {
    return this.journal?.bytesSince(this.current?.seq ?? 0) ?? 0;
  }

  /**
   * The ops that bring a mirror current at sequence `seq` up to now — for a
   * process that already mounted a snapshot (a warm worker). Undefined when the
   * journal no longer holds them: start from a snapshot.
   */
  delta(seq: number): VfsOp[] | undefined {
    this.live();
    return this.journal?.since(seq);
  }

  /** The file system as it is now, as a cached pack plus the ops since it. */
  snapshot(): VfsSnapshot {
    this.live();
    const journal = (this.journal ??= new VfsJournal(this.fs, { maxOps: this.maxDeltaOps, maxBytes: MIN_DELTA_BYTES }));
    const pack = this.current;
    const ops = pack && journal.since(pack.seq);
    if (pack && ops) return { ...carried(pack.held), ops, seq: journal.seq };
    const seq = journal.seq;
    const next = this.extend(seq) ?? this.rebuild(seq);
    const held = next.held;
    this.current = { ...next, seq };
    journal.trim(seq);
    journal.limit({ maxBytes: Math.max(MIN_DELTA_BYTES, held.byteLength * this.maxDeltaRatio) });
    return { ...carried(held), ops: [], seq };
  }

  /** Stop journaling and drop the pack. Further use throws: a disposed holder would hand out a stale file system. */
  dispose(): void {
    this.disposed = true;
    this.journal?.dispose();
    this.journal = undefined;
    this.current = undefined;
  }

  /** A whole new pack: the project copied in full. */
  private rebuild(seq: number): HeldState {
    // Sort the project once for both the index and the version baseline.
    const paths = this.fs.list();
    const held = this.partsHolder
      ? this.partsHolder(packListedParts(this.fs, paths, seq))
      : this.holder(packFileSystem(this.fs, seq, MAX_PACK_CONTENTS, paths));
    this.builds++;
    return { held, versions: versionsOf(this.fs, paths), dead: 0 };
  }

  /** The current pack plus only what changed; undefined when there is none to extend or too much of it is dead (the caller builds whole). */
  private extend(seq: number): HeldState | undefined {
    const previous = this.current;
    if (!previous || !(this.partsAppender || this.appender)) return undefined;
    const plan = planAppend(this.fs, previous);
    const total = plan.contentsLowerBound;
    if (total > MAX_PACK_CONTENTS || (plan.dead > this.minCompactBytes && plan.dead > total * this.maxDeadRatio)) return undefined;
    let held: HeldPack;
    let versions: Map<string, number>;
    if (this.partsAppender) {
      const built = appendParts(this.fs, seq, plan);
      held = this.partsAppender(previous.held, built.parts);
      versions = built.versions;
    } else {
      const built = buildAppend(this.fs, seq, plan);
      held = this.appender!(previous.held, built.index, built.appended);
      versions = built.versions;
    }
    this.appends++;
    return { held, versions, dead: plan.dead };
  }

  private live(): void {
    if (this.disposed) throw new Error('These snapshots were disposed; the file system is no longer tracked.');
  }
}

/** The snapshot fields a held pack contributes. */
function carried(held: HeldPack): Pick<VfsSnapshot, 'pack' | 'contents'> {
  return held.contents === undefined ? { pack: held.index } : { pack: held.index, contents: held.contents };
}

/**
 * Load a snapshot into a new, empty file system (no change events). The pack
 * becomes the file system's base layer, read on demand — O(1) beyond its
 * header — and each file's contents are copied out on first read; the pack
 * is released once every file was read, replaced or removed. A snapshot that
 * carries a contents handle needs `open` to turn it into readable contents.
 */
export function mountSnapshot(fs: VirtualFileSystem, snapshot: VfsSnapshot, open: PackContentsOpener = noContentsOpener): void {
  fs.mountPack(new PackReader(snapshot.pack, snapshot.contents === undefined ? undefined : open(snapshot.contents)));
  applyOps(fs, snapshot.ops);
}
