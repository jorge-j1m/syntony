import { HlcClock, compareHlc, maxHlc, type Hlc } from "./hlc.js";
import { mergeInto } from "./merge.js";
import { uuidToTypeId } from "./node-id.js";
import type { Delta, Entry, Store } from "./store.js";

const EMPTY_VALUE = new Uint8Array(0);

export interface EngineOptions {
  /** This node's 16-byte identity; stamped as `writer` on every local write. */
  selfId: Uint8Array;
  /** Wall-clock source in integer milliseconds (injected for determinism). */
  now: () => bigint;
  /** Optional state to load on construction (peer sync or backstop, §10.3). */
  initial?: Store;
}

/** Per-key introspection surface (§14). */
export interface EntryInfo {
  /** The version of this key. */
  hlc: Hlc;
  /** Raw 16-byte writer id. */
  writer: Uint8Array;
  /** Rendered `node_…` form of the writer. */
  writerTypeId: string;
  /** Whether this key is currently a tombstone. */
  deleted: boolean;
}

/**
 * The CRDT replication engine (§6, §10, §14): a local LWW-map over HLC-versioned
 * entries. Reads are local and instant; writes are local, stamped, and queued
 * for background dissemination. Merge is idempotent, so applying deltas (eager
 * dissemination, Path A) or anti-entropy responses (Path B) in any order
 * converges.
 *
 * The engine is transport-agnostic: it produces deltas and digests and consumes
 * remote deltas, but never performs I/O. A `Transport` drives it.
 */
export class CrdtEngine {
  readonly #self: Uint8Array;
  readonly #selfTypeId: string;
  readonly #clock: HlcClock;
  readonly #store: Store = new Map();
  /** Keys written locally since the last drain, awaiting eager dissemination. */
  readonly #outbound = new Set<string>();

  constructor(opts: EngineOptions) {
    this.#self = opts.selfId;
    this.#selfTypeId = uuidToTypeId(opts.selfId);
    this.#clock = new HlcClock(opts.now);
    if (opts.initial) {
      // Load-then-merge (§10.3): adopt loaded entries and advance the clock past
      // them so we never issue a write that loses to our own loaded state.
      for (const [key, entry] of opts.initial) this.#store.set(key, entry);
      this.#advanceClockTo(opts.initial.values());
    }
  }

  /** Local, instant read. Absent if the key is missing or tombstoned (§14). */
  get(key: string): Uint8Array | undefined {
    const entry = this.#store.get(key);
    if (entry === undefined || entry.deleted) return undefined;
    return entry.value;
  }

  /** Whether a live (non-tombstoned) value exists for the key. */
  has(key: string): boolean {
    const entry = this.#store.get(key);
    return entry !== undefined && !entry.deleted;
  }

  /** Local write: stamps a fresh HLC and `writer = self`, queues a delta (§14). */
  set(key: string, value: Uint8Array): Entry {
    return this.#write(key, value, false);
  }

  /** Tombstone write (§6.3); same non-blocking guarantees as {@link set}. */
  delete(key: string): Entry {
    return this.#write(key, EMPTY_VALUE, true);
  }

  #write(key: string, value: Uint8Array, deleted: boolean): Entry {
    const entry: Entry = {
      value,
      deleted,
      hlc: this.#clock.tick(),
      writer: this.#self,
    };
    this.#store.set(key, entry);
    this.#outbound.add(key);
    return entry;
  }

  /**
   * Merge a remote delta (eager dissemination or anti-entropy response, §10).
   * Advances the local clock against the batch's maximum HLC (§7.3) and returns
   * the keys that actually changed. Does not re-queue for dissemination —
   * completeness is guaranteed by anti-entropy (Path B), so Path A carries only
   * local writes and cannot loop.
   */
  applyRemote(delta: Delta): string[] {
    if (delta.size === 0) return [];
    this.#advanceClockTo(delta.values());
    return mergeInto(this.#store, delta);
  }

  #advanceClockTo(entries: Iterable<Entry>): void {
    let observed: Hlc | undefined;
    for (const entry of entries) {
      observed = observed === undefined ? entry.hlc : maxHlc(observed, entry.hlc);
    }
    if (observed !== undefined) this.#clock.receive(observed);
  }

  /** Per-key version map for anti-entropy, including tombstones (§10.2). */
  digest(): Map<string, Hlc> {
    const digest = new Map<string, Hlc>();
    for (const [key, entry] of this.#store) digest.set(key, entry.hlc);
    return digest;
  }

  /**
   * The entries this node holds that a peer (described by its digest) is missing
   * or holds at an older version (§10.2) — the delta to send back in a digest
   * exchange.
   */
  diffAgainst(peerDigest: Map<string, Hlc>): Delta {
    const delta: Delta = new Map();
    for (const [key, entry] of this.#store) {
      const peerHlc = peerDigest.get(key);
      if (peerHlc === undefined || compareHlc(entry.hlc, peerHlc) > 0) {
        delta.set(key, entry);
      }
    }
    return delta;
  }

  /** Pull queued local deltas for eager dissemination and clear the queue (§10.1). */
  drainOutbound(): Delta {
    const delta: Delta = new Map();
    for (const key of this.#outbound) {
      const entry = this.#store.get(key);
      if (entry !== undefined) delta.set(key, entry);
    }
    this.#outbound.clear();
    return delta;
  }

  /** Live (non-tombstoned) keys (§14). */
  keys(): string[] {
    const keys: string[] = [];
    for (const [key, entry] of this.#store) {
      if (!entry.deleted) keys.push(key);
    }
    return keys;
  }

  /** Full versioned store including tombstones — for backstop snapshots (§13). */
  snapshot(): Store {
    return new Map(this.#store);
  }

  /** Per-key introspection (§14): version, writer, tombstone state. */
  inspect(key: string): EntryInfo | undefined {
    const entry = this.#store.get(key);
    if (entry === undefined) return undefined;
    return {
      hlc: entry.hlc,
      writer: entry.writer,
      writerTypeId: uuidToTypeId(entry.writer),
      deleted: entry.deleted,
    };
  }

  /** This node's identity. */
  get selfId(): Uint8Array {
    return this.#self;
  }

  /** This node's rendered `node_…` id. */
  get selfTypeId(): string {
    return this.#selfTypeId;
  }

  /** Number of entries held, including tombstones. */
  get size(): number {
    return this.#store.size;
  }
}
