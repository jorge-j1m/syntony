import { describe, expect, it } from "vitest";
import { NodeStatus } from "./membership.js";
import { Syntony } from "./syntony.js";

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array | undefined) => (b ? new TextDecoder().decode(b) : undefined);

// Deterministic identity for assertions that need a known node id.
const fixedId = new Uint8Array(16).fill(0x11);
function deterministic(seed = 1n) {
  return {
    nodeId: fixedId,
    now: () => seed,
    randomBytes: (n: number) => new Uint8Array(n).fill(0),
  };
}

describe("Syntony identity (§8)", () => {
  it("renders a node_ TypeID for its identity", () => {
    const node = new Syntony({ nodeId: fixedId });
    expect(node.typeId).toMatch(/^node_/);
  });

  it("defaults its label to a deterministic mnemonic", () => {
    const a = new Syntony({ nodeId: fixedId });
    const b = new Syntony({ nodeId: fixedId });
    expect(a.label).toBe(b.label);
    expect(a.label).toMatch(/^[a-z]+-[a-z]+-[a-z]+$/);
  });

  it("honors a user-supplied label (§8.4)", () => {
    const node = new Syntony({ nodeId: fixedId, label: "checkout-1" });
    expect(node.label).toBe("checkout-1");
  });

  it("generates a valid identity with zero configuration", () => {
    const node = new Syntony();
    expect(node.typeId).toMatch(/^node_[0-9a-hjkmnp-tv-z]{26}$/);
    expect(node.nodeId).toHaveLength(16);
  });
});

describe("Syntony public API (§14)", () => {
  it("reads back what it writes", () => {
    const node = new Syntony(deterministic());
    node.set("greeting", bytes("hello"));
    expect(text(node.get("greeting"))).toBe("hello");
  });

  it("returns undefined for an absent key", () => {
    const node = new Syntony(deterministic());
    expect(node.get("missing")).toBeUndefined();
  });

  it("reads a deleted key as absent and drops it from keys()", () => {
    const node = new Syntony(deterministic());
    node.set("a", bytes("1"));
    node.set("b", bytes("2"));
    node.delete("a");
    expect(node.has("a")).toBe(false);
    expect(node.keys()).toEqual(["b"]);
  });

  it("never throws on set (non-blocking guarantee)", () => {
    const node = new Syntony(deterministic());
    expect(() => node.set("k", bytes("v"))).not.toThrow();
  });
});

describe("Syntony introspection (§14)", () => {
  it("reports self as an ALIVE member", () => {
    const node = new Syntony(deterministic());
    expect(node.self().status).toBe(NodeStatus.ALIVE);
    expect(node.members().map((m) => m.typeIdStr)).toContain(node.typeId);
  });

  it("exposes per-key version and writer for a key it wrote", () => {
    const node = new Syntony({ ...deterministic(), nodeId: fixedId });
    node.set("k", bytes("v"));
    const info = node.inspect("k")!;
    expect(info.writer).toEqual(fixedId);
    expect(info.writerTypeId).toBe(node.typeId);
    expect(info.deleted).toBe(false);
  });
});
