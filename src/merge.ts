import { compareHlc } from "./hlc.js";
import { compareWriter } from "./node-id.js";
import type { Delta, Entry, Store } from "./store.js";

/**
 * Resolve two entries for the same key (§6.4). The per-key lattice is a chained
 * lexicographic pair `((physical, logical), writer)`: the greater HLC wins; on
 * an HLC tie the higher writer wins (§8.3); a full tie means the same write, so
 * either is correct and we return the first.
 */
export function winner(e1: Entry, e2: Entry): Entry {
  const c = compareHlc(e1.hlc, e2.hlc);
  if (c !== 0) return c > 0 ? e1 : e2;
  const w = compareWriter(e1.writer, e2.writer);
  if (w !== 0) return w > 0 ? e1 : e2;
  return e1;
}

/**
 * Pointwise join over the union of keys (§6.4): for a key present in either
 * state, take the {@link winner}; an absent key (⊥) loses to any present entry.
 * Pure — neither input is mutated. Commutative, associative, and idempotent by
 * construction.
 */
export function merge(a: Store, b: Store): Store {
  const result: Store = new Map(a);
  for (const [key, entry] of b) {
    const existing = result.get(key);
    result.set(key, existing === undefined ? entry : winner(existing, entry));
  }
  return result;
}

/**
 * Apply a delta into `target` in place, returning the keys that actually
 * changed (a winning incoming entry). Used by the engine to drive change
 * notifications and snapshot scheduling without recomputing a full diff.
 */
export function mergeInto(target: Store, delta: Delta): string[] {
  const changed: string[] = [];
  for (const [key, incoming] of delta) {
    const existing = target.get(key);
    if (existing === undefined) {
      target.set(key, incoming);
      changed.push(key);
      continue;
    }
    const win = winner(existing, incoming);
    if (win !== existing) {
      target.set(key, win);
      changed.push(key);
    }
  }
  return changed;
}
