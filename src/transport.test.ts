import { describe, expect, it } from "vitest";
import { Syntony } from "./syntony.js";
import { MemoryHub } from "./transport.js";

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array | undefined) => (b ? new TextDecoder().decode(b) : undefined);

function makeNode(idByte: number, ms: bigint): Syntony {
  return new Syntony({
    nodeId: new Uint8Array(16).fill(idByte),
    now: () => ms,
    randomBytes: (n) => new Uint8Array(n).fill(0),
    grpcAddress: `10.0.0.${idByte}:7000`,
  });
}

describe("MemoryHub eager dissemination (Path A, §10.1)", () => {
  it("delivers a local write to every peer", () => {
    const a = makeNode(1, 10n);
    const b = makeNode(2, 10n);
    const c = makeNode(3, 10n);
    const hub = new MemoryHub();
    hub.register(a, b, c);

    a.set("x", bytes("on"));
    hub.disseminate();

    expect(text(b.get("x"))).toBe("on");
    expect(text(c.get("x"))).toBe("on");
  });
});

describe("MemoryHub anti-entropy (Path B, §10.2)", () => {
  it("heals a write that never went out via eager dissemination", () => {
    const a = makeNode(1, 10n);
    const b = makeNode(2, 10n);
    const hub = new MemoryHub();
    hub.register(a, b);

    a.set("y", bytes("late"));
    a.engine.drainOutbound(); // simulate the eager delta being dropped/lost
    expect(b.get("y")).toBeUndefined();

    hub.antiEntropy();
    expect(text(b.get("y"))).toBe("late");
  });

  it("converges conflicting writes to the higher-HLC winner (§5.3)", () => {
    const a = makeNode(1, 1n); // earlier clock
    const b = makeNode(2, 5n); // later clock
    const hub = new MemoryHub();
    hub.register(a, b);

    a.set("flag", bytes("from-a"));
    b.set("flag", bytes("from-b")); // higher physical time wins

    hub.antiEntropy();
    expect(text(a.get("flag"))).toBe("from-b");
    expect(text(b.get("flag"))).toBe("from-b");
  });
});

describe("MemoryHub seed-based join (§9.7)", () => {
  it("shares the seed's full member list with a joining node", () => {
    const seed = makeNode(1, 10n);
    const second = makeNode(2, 10n);
    const third = makeNode(3, 10n);
    const hub = new MemoryHub();
    hub.register(seed, second, third);

    hub.join(second, seed); // second joins via seed
    hub.join(third, seed); // third joins via seed and should learn about second

    const seenByThird = third.members().map((m) => m.typeIdStr);
    expect(seenByThird).toContain(seed.typeId);
    expect(seenByThird).toContain(second.typeId);
    expect(seed.members().map((m) => m.typeIdStr)).toContain(third.typeId);
  });
});

describe("MemoryHub converge (full cluster)", () => {
  it("brings a fan of writers to a single agreed state", () => {
    const nodes = [makeNode(1, 100n), makeNode(2, 101n), makeNode(3, 102n)];
    const hub = new MemoryHub();
    hub.register(...nodes);

    nodes[0]!.set("a", bytes("1"));
    nodes[1]!.set("b", bytes("2"));
    nodes[2]!.set("c", bytes("3"));

    hub.converge();

    for (const node of nodes) {
      expect(text(node.get("a"))).toBe("1");
      expect(text(node.get("b"))).toBe("2");
      expect(text(node.get("c"))).toBe("3");
    }
  });
});
