import type { Hlc } from "./hlc.js";

/**
 * A versioned store entry (§6.2). An `Entry` is structured state, not a bare
 * value: the version metadata and origin live alongside the value so merges and
 * recovery resolve correctly. Values are **opaque bytes** — the core never
 * interprets them; encoding is the consumer's concern.
 */
export interface Entry {
  /** Opaque payload; empty when `deleted` is true. */
  readonly value: Uint8Array;
  /** True → tombstone; the key reads as absent (§6.3). */
  readonly deleted: boolean;
  /** Version (§7). */
  readonly hlc: Hlc;
  /** 16 raw bytes of the originating node id; also the LWW tie-break (§8.3). */
  readonly writer: Uint8Array;
}

/** The replicated state: a map from UTF-8 string keys to entries (§6.1). */
export type Store = Map<string, Entry>;

/**
 * A delta is a partial `Store` — the set of `(key, entry)` pairs that changed
 * (§6.5). Because every per-key merge is a max over a total order, a delta is
 * just a small state and joins identically.
 */
export type Delta = Map<string, Entry>;
