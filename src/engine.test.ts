import { beforeEach, describe, expect, it } from "vitest";
import { CrdtEngine } from "./engine.js";
import { compareHlc } from "./hlc.js";

const idA = new Uint8Array(16).fill(0xaa);
const idB = new Uint8Array(16).fill(0xbb);
const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array | undefined) => (b ? new TextDecoder().decode(b) : undefined);

/** A controllable wall clock for deterministic HLC behavior. */
function makeClock(start = 1n) {
  const state = { ms: start };
  return { now: () => state.ms, set: (ms: bigint) => (state.ms = ms) };
}

describe("CrdtEngine local API (§14)", () => {
  let clock: ReturnType<typeof makeClock>;
  let engine: CrdtEngine;

  beforeEach(() => {
    clock = makeClock();
    engine = new CrdtEngine({ selfId: idA, now: clock.now });
  });

  it("reads back a value it set", () => {
    engine.set("flag", bytes("on"));
    expect(text(engine.get("flag"))).toBe("on");
  });

  it("returns undefined for a missing key", () => {
    expect(engine.get("nope")).toBeUndefined();
  });

  it("reads a deleted key as absent (tombstone, §6.3)", () => {
    engine.set("flag", bytes("on"));
    engine.delete("flag");
    expect(engine.get("flag")).toBeUndefined();
    expect(engine.has("flag")).toBe(false);
  });

  it("stamps writes with writer = self", () => {
    const entry = engine.set("flag", bytes("on"));
    expect(entry.writer).toEqual(idA);
  });

  it("produces strictly increasing versions for successive writes", () => {
    const first = engine.set("flag", bytes("a"));
    const second = engine.set("flag", bytes("b"));
    expect(compareHlc(second.hlc, first.hlc)).toBe(1);
  });

  it("a delete on an absent key still writes a tombstone", () => {
    const entry = engine.delete("ghost");
    expect(entry.deleted).toBe(true);
    expect(engine.snapshot().has("ghost")).toBe(true);
  });
});

describe("CrdtEngine merge / clock advancement (§7.3, §10)", () => {
  it("a newer remote entry overrides the local value", () => {
    const clock = makeClock(5n);
    const engine = new CrdtEngine({ selfId: idA, now: clock.now });
    engine.set("k", bytes("local"));
    const remote = new Map([
      ["k", { value: bytes("remote"), deleted: false, hlc: { physical: 99n, logical: 0n }, writer: idB }],
    ]);
    engine.applyRemote(remote);
    expect(text(engine.get("k"))).toBe("remote");
  });

  it("ignores an older remote entry", () => {
    const clock = makeClock(50n);
    const engine = new CrdtEngine({ selfId: idA, now: clock.now });
    engine.set("k", bytes("local"));
    const remote = new Map([
      ["k", { value: bytes("stale"), deleted: false, hlc: { physical: 1n, logical: 0n }, writer: idB }],
    ]);
    const changed = engine.applyRemote(remote);
    expect(text(engine.get("k"))).toBe("local");
    expect(changed).toEqual([]);
  });

  it("advances the local clock so the next local write beats the merged remote (§7.3)", () => {
    const clock = makeClock(5n);
    const engine = new CrdtEngine({ selfId: idA, now: clock.now });
    const remote = new Map([
      ["k", { value: bytes("remote"), deleted: false, hlc: { physical: 999n, logical: 7n }, writer: idB }],
    ]);
    engine.applyRemote(remote);
    const next = engine.set("other", bytes("v"));
    expect(compareHlc(next.hlc, { physical: 999n, logical: 7n })).toBe(1);
  });

  it("reports the changed keys from a merge", () => {
    const engine = new CrdtEngine({ selfId: idA, now: makeClock().now });
    const remote = new Map([
      ["new", { value: bytes("v"), deleted: false, hlc: { physical: 10n, logical: 0n }, writer: idB }],
    ]);
    expect(engine.applyRemote(remote)).toEqual(["new"]);
  });
});

describe("CrdtEngine anti-entropy (§10.2)", () => {
  it("digest reports a per-key HLC including tombstones", () => {
    const engine = new CrdtEngine({ selfId: idA, now: makeClock().now });
    engine.set("live", bytes("v"));
    engine.delete("dead");
    const digest = engine.digest();
    expect(digest.has("live")).toBe(true);
    expect(digest.has("dead")).toBe(true);
  });

  it("diffAgainst returns entries newer than or missing from a peer digest", () => {
    const clock = makeClock(10n);
    const engine = new CrdtEngine({ selfId: idA, now: clock.now });
    engine.set("shared", bytes("v2"));
    engine.set("onlyhere", bytes("v"));
    const peerDigest = new Map([["shared", { physical: 1n, logical: 0n }]]); // peer has older shared, no onlyhere
    const diff = engine.diffAgainst(peerDigest);
    expect(new Set(diff.keys())).toEqual(new Set(["shared", "onlyhere"]));
  });

  it("diffAgainst excludes entries the peer already has at an equal or newer version", () => {
    const engine = new CrdtEngine({ selfId: idA, now: makeClock(10n).now });
    const entry = engine.set("k", bytes("v"));
    const peerDigest = new Map([["k", entry.hlc]]);
    expect(engine.diffAgainst(peerDigest).size).toBe(0);
  });

  it("two divergent engines converge after a bidirectional digest/diff exchange", () => {
    const a = new CrdtEngine({ selfId: idA, now: makeClock(1n).now });
    const b = new CrdtEngine({ selfId: idB, now: makeClock(1n).now });
    a.set("x", bytes("from-a"));
    b.set("y", bytes("from-b"));

    // A pulls what it's missing from B, and vice-versa.
    a.applyRemote(b.diffAgainst(a.digest()));
    b.applyRemote(a.diffAgainst(b.digest()));

    expect(text(a.get("x"))).toBe("from-a");
    expect(text(a.get("y"))).toBe("from-b");
    expect(text(b.get("x"))).toBe("from-a");
    expect(text(b.get("y"))).toBe("from-b");
  });
});

describe("CrdtEngine dissemination (Path A, §10.1)", () => {
  it("drainOutbound returns queued local deltas then clears the queue", () => {
    const engine = new CrdtEngine({ selfId: idA, now: makeClock().now });
    engine.set("a", bytes("1"));
    engine.set("b", bytes("2"));
    const first = engine.drainOutbound();
    expect(new Set(first.keys())).toEqual(new Set(["a", "b"]));
    expect(engine.drainOutbound().size).toBe(0);
  });

  it("does not re-queue entries learned from a remote merge", () => {
    const engine = new CrdtEngine({ selfId: idA, now: makeClock().now });
    const remote = new Map([
      ["k", { value: bytes("v"), deleted: false, hlc: { physical: 10n, logical: 0n }, writer: idB }],
    ]);
    engine.applyRemote(remote);
    expect(engine.drainOutbound().size).toBe(0);
  });
});

describe("CrdtEngine introspection (§14)", () => {
  it("keys lists live keys and excludes tombstones", () => {
    const engine = new CrdtEngine({ selfId: idA, now: makeClock().now });
    engine.set("a", bytes("1"));
    engine.set("b", bytes("2"));
    engine.delete("b");
    expect(new Set(engine.keys())).toEqual(new Set(["a"]));
  });

  it("inspect exposes per-key version, writer, and deleted state", () => {
    const engine = new CrdtEngine({ selfId: idA, now: makeClock().now });
    const entry = engine.set("a", bytes("1"));
    const info = engine.inspect("a")!;
    expect(info.hlc).toEqual(entry.hlc);
    expect(info.writer).toEqual(idA);
    expect(info.writerTypeId).toMatch(/^node_/);
    expect(info.deleted).toBe(false);
  });
});
