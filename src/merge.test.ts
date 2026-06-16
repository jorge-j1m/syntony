import { describe, expect, it } from "vitest";
import type { Hlc } from "./hlc.js";
import { merge, mergeInto, winner } from "./merge.js";
import type { Entry, Store } from "./store.js";

const hlc = (physical: number, logical: number): Hlc => ({
  physical: BigInt(physical),
  logical: BigInt(logical),
});

/** A writer id whose first byte is `b` (the rest zero) — enough to order ties. */
const writer = (b: number): Uint8Array => {
  const w = new Uint8Array(16);
  w[0] = b;
  return w;
};

const entry = (
  opts: Partial<Entry> & { hlc: Hlc; writer: Uint8Array },
): Entry => ({
  value: opts.value ?? new Uint8Array([1]),
  deleted: opts.deleted ?? false,
  hlc: opts.hlc,
  writer: opts.writer,
});

const store = (...pairs: Array<[string, Entry]>): Store => new Map(pairs);

describe("winner (§6.4)", () => {
  it("the greater HLC wins regardless of writer", () => {
    const high = entry({ hlc: hlc(10, 0), writer: writer(1) });
    const low = entry({ hlc: hlc(5, 0), writer: writer(9) });
    expect(winner(high, low)).toBe(high);
    expect(winner(low, high)).toBe(high);
  });

  it("breaks an HLC tie by the higher writer (§8.3)", () => {
    const a = entry({ hlc: hlc(5, 0), writer: writer(2) });
    const b = entry({ hlc: hlc(5, 0), writer: writer(7) });
    expect(winner(a, b)).toBe(b);
    expect(winner(b, a)).toBe(b);
  });

  it("a later delete beats an earlier live write", () => {
    const live = entry({ hlc: hlc(5, 0), writer: writer(1), value: new Uint8Array([42]) });
    const tomb = entry({ hlc: hlc(6, 0), writer: writer(1), deleted: true, value: new Uint8Array() });
    expect(winner(live, tomb)).toBe(tomb);
  });

  it("a later live write un-deletes an earlier tombstone", () => {
    const tomb = entry({ hlc: hlc(5, 0), writer: writer(1), deleted: true, value: new Uint8Array() });
    const live = entry({ hlc: hlc(6, 0), writer: writer(1), value: new Uint8Array([42]) });
    expect(winner(tomb, live)).toBe(live);
  });
});

describe("merge (§6.4 pointwise join)", () => {
  it("keeps the winning entry per key", () => {
    const a = store(["k", entry({ hlc: hlc(5, 0), writer: writer(1) })]);
    const b = store(["k", entry({ hlc: hlc(8, 0), writer: writer(1) })]);
    expect(merge(a, b).get("k")!.hlc).toEqual(hlc(8, 0));
  });

  it("a present entry beats an absent key (⊥ loses)", () => {
    const a = store(["only-a", entry({ hlc: hlc(1, 0), writer: writer(1) })]);
    const b = store(["only-b", entry({ hlc: hlc(1, 0), writer: writer(1) })]);
    const m = merge(a, b);
    expect(m.has("only-a")).toBe(true);
    expect(m.has("only-b")).toBe(true);
  });

  it("does not mutate its inputs", () => {
    const a = store(["k", entry({ hlc: hlc(5, 0), writer: writer(1) })]);
    const b = store(["k", entry({ hlc: hlc(8, 0), writer: writer(1) })]);
    merge(a, b);
    expect(a.get("k")!.hlc).toEqual(hlc(5, 0));
    expect(b.get("k")!.hlc).toEqual(hlc(8, 0));
  });
});

describe("semilattice laws (§5.2)", () => {
  const a = store(
    ["x", entry({ hlc: hlc(3, 0), writer: writer(1) })],
    ["y", entry({ hlc: hlc(5, 1), writer: writer(2) })],
  );
  const b = store(
    ["y", entry({ hlc: hlc(5, 0), writer: writer(9) })],
    ["z", entry({ hlc: hlc(2, 0), writer: writer(1), deleted: true, value: new Uint8Array() })],
  );
  const c = store(
    ["x", entry({ hlc: hlc(3, 0), writer: writer(8) })],
    ["z", entry({ hlc: hlc(7, 0), writer: writer(1) })],
  );

  it("is commutative: merge(a,b) == merge(b,a)", () => {
    expect(merge(a, b)).toEqual(merge(b, a));
  });

  it("is associative: merge(merge(a,b),c) == merge(a,merge(b,c))", () => {
    expect(merge(merge(a, b), c)).toEqual(merge(a, merge(b, c)));
  });

  it("is idempotent: merge(a,a) == a and merge(merge(a,b),b) == merge(a,b)", () => {
    expect(merge(a, a)).toEqual(a);
    const ab = merge(a, b);
    expect(merge(ab, b)).toEqual(ab);
  });
});

describe("mergeInto (in-place apply, returns changed keys)", () => {
  it("applies a winning delta and reports the changed key", () => {
    const target = store(["k", entry({ hlc: hlc(1, 0), writer: writer(1) })]);
    const delta = store(["k", entry({ hlc: hlc(9, 0), writer: writer(1) })]);
    const changed = mergeInto(target, delta);
    expect(target.get("k")!.hlc).toEqual(hlc(9, 0));
    expect(changed).toEqual(["k"]);
  });

  it("reports no change when the incoming entry loses", () => {
    const target = store(["k", entry({ hlc: hlc(9, 0), writer: writer(1) })]);
    const delta = store(["k", entry({ hlc: hlc(1, 0), writer: writer(1) })]);
    const changed = mergeInto(target, delta);
    expect(target.get("k")!.hlc).toEqual(hlc(9, 0));
    expect(changed).toEqual([]);
  });
});
