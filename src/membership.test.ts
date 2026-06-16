import { describe, expect, it } from "vitest";
import {
  Membership,
  NodeStatus,
  supersedes,
  type NodeState,
} from "./membership.js";

function node(
  idByte: number,
  status: NodeStatus,
  incarnation: number | bigint,
): NodeState {
  const nodeId = new Uint8Array(16).fill(idByte);
  return {
    nodeId,
    typeIdStr: `node_${idByte}`,
    label: `n${idByte}`,
    grpcAddress: `10.0.0.${idByte}:7000`,
    status,
    incarnation: BigInt(incarnation),
  };
}

function makeClock(start = 0n) {
  const state = { ms: start };
  return { now: () => state.ms, advance: (by: bigint) => (state.ms += by) };
}

describe("supersedes (§9.4 precedence)", () => {
  it("Alive overrides an older Alive but not an equal or newer one", () => {
    expect(supersedes(node(1, NodeStatus.ALIVE, 2), node(1, NodeStatus.ALIVE, 1))).toBe(true);
    expect(supersedes(node(1, NodeStatus.ALIVE, 1), node(1, NodeStatus.ALIVE, 1))).toBe(false);
    expect(supersedes(node(1, NodeStatus.ALIVE, 1), node(1, NodeStatus.ALIVE, 2))).toBe(false);
  });

  it("Alive overrides Suspect only with a strictly higher incarnation", () => {
    expect(supersedes(node(1, NodeStatus.ALIVE, 2), node(1, NodeStatus.SUSPECT, 1))).toBe(true);
    expect(supersedes(node(1, NodeStatus.ALIVE, 1), node(1, NodeStatus.SUSPECT, 1))).toBe(false);
  });

  it("Suspect overrides Alive at an equal or older incarnation", () => {
    expect(supersedes(node(1, NodeStatus.SUSPECT, 1), node(1, NodeStatus.ALIVE, 1))).toBe(true);
    expect(supersedes(node(1, NodeStatus.SUSPECT, 2), node(1, NodeStatus.ALIVE, 1))).toBe(true);
    expect(supersedes(node(1, NodeStatus.SUSPECT, 1), node(1, NodeStatus.ALIVE, 2))).toBe(false);
  });

  it("Confirm (FAILED) overrides any Alive or Suspect regardless of incarnation", () => {
    expect(supersedes(node(1, NodeStatus.FAILED, 1), node(1, NodeStatus.ALIVE, 99))).toBe(true);
    expect(supersedes(node(1, NodeStatus.FAILED, 1), node(1, NodeStatus.SUSPECT, 99))).toBe(true);
  });

  it("a terminal record (FAILED/LEFT) is never superseded by an active update", () => {
    expect(supersedes(node(1, NodeStatus.ALIVE, 99), node(1, NodeStatus.FAILED, 1))).toBe(false);
    expect(supersedes(node(1, NodeStatus.ALIVE, 99), node(1, NodeStatus.LEFT, 1))).toBe(false);
  });
});

describe("Membership.apply (roster + precedence)", () => {
  const self = node(0, NodeStatus.ALIVE, 0);

  it("adds an unknown member and reports the change", () => {
    const m = new Membership({ self, now: makeClock().now });
    expect(m.apply(node(1, NodeStatus.ALIVE, 0))).toBe(true);
    expect(m.get(node(1, NodeStatus.ALIVE, 0).nodeId)?.status).toBe(NodeStatus.ALIVE);
  });

  it("ignores a stale update", () => {
    const m = new Membership({ self, now: makeClock().now });
    m.apply(node(1, NodeStatus.ALIVE, 5));
    expect(m.apply(node(1, NodeStatus.ALIVE, 3))).toBe(false);
    expect(m.get(node(1, 0, 0).nodeId)?.incarnation).toBe(5n);
  });

  it("aliveMembers excludes failed nodes", () => {
    const m = new Membership({ self, now: makeClock().now });
    m.apply(node(1, NodeStatus.ALIVE, 0));
    m.apply(node(2, NodeStatus.FAILED, 0));
    const ids = m.aliveMembers().map((n) => n.nodeId[0]);
    expect(ids).toContain(1);
    expect(ids).not.toContain(2);
  });
});

describe("Membership self-refutation (§9.4)", () => {
  it("bumps its own incarnation and re-asserts ALIVE when suspected", () => {
    const self = node(0, NodeStatus.ALIVE, 4);
    const m = new Membership({ self, now: makeClock().now });
    m.apply(node(0, NodeStatus.SUSPECT, 4)); // someone suspects us at our current incarnation
    expect(m.self.status).toBe(NodeStatus.ALIVE);
    expect(m.self.incarnation).toBe(5n);
  });

  it("refutes an attempt to confirm self as failed", () => {
    const self = node(0, NodeStatus.ALIVE, 4);
    const m = new Membership({ self, now: makeClock().now });
    m.apply(node(0, NodeStatus.FAILED, 4));
    expect(m.self.status).toBe(NodeStatus.ALIVE);
    expect(m.self.incarnation).toBeGreaterThan(4n);
  });
});

describe("Membership suspicion lifecycle (§9.3, §9.4)", () => {
  it("promotes a suspect to FAILED only after the suspicion timeout", () => {
    const clock = makeClock();
    const m = new Membership({
      self: node(0, NodeStatus.ALIVE, 0),
      now: clock.now,
      suspicionTimeoutMs: 1000n,
    });
    m.apply(node(1, NodeStatus.ALIVE, 0));
    m.suspect(node(1, 0, 0).nodeId);
    expect(m.get(node(1, 0, 0).nodeId)?.status).toBe(NodeStatus.SUSPECT);

    clock.advance(500n);
    expect(m.tick()).toEqual([]);

    clock.advance(600n); // now 1100ms > timeout
    const confirms = m.tick();
    expect(confirms.map((n) => n.nodeId[0])).toEqual([1]);
    expect(m.get(node(1, 0, 0).nodeId)?.status).toBe(NodeStatus.FAILED);
  });

  it("a refutation before the timeout cancels the suspicion", () => {
    const clock = makeClock();
    const m = new Membership({
      self: node(0, NodeStatus.ALIVE, 0),
      now: clock.now,
      suspicionTimeoutMs: 1000n,
    });
    m.apply(node(1, NodeStatus.ALIVE, 0));
    m.suspect(node(1, 0, 0).nodeId);
    m.apply(node(1, NodeStatus.ALIVE, 1)); // node refutes with higher incarnation

    clock.advance(2000n);
    expect(m.tick()).toEqual([]);
    expect(m.get(node(1, 0, 0).nodeId)?.status).toBe(NodeStatus.ALIVE);
  });
});

describe("Membership round-robin probe selection (§9.6)", () => {
  it("covers every alive peer exactly once per full traversal", () => {
    const m = new Membership({
      self: node(0, NodeStatus.ALIVE, 0),
      now: makeClock().now,
      random: () => 0.5,
    });
    m.apply(node(1, NodeStatus.ALIVE, 0));
    m.apply(node(2, NodeStatus.ALIVE, 0));
    m.apply(node(3, NodeStatus.ALIVE, 0));

    const cycle = [m.nextProbeTarget(), m.nextProbeTarget(), m.nextProbeTarget()];
    const probed = cycle.map((n) => n?.nodeId[0]).sort();
    expect(probed).toEqual([1, 2, 3]);
  });

  it("never selects self", () => {
    const m = new Membership({ self: node(0, NodeStatus.ALIVE, 0), now: makeClock().now });
    m.apply(node(1, NodeStatus.ALIVE, 0));
    for (let i = 0; i < 5; i++) {
      expect(m.nextProbeTarget()?.nodeId[0]).not.toBe(0);
    }
  });

  it("returns undefined when there are no peers", () => {
    const m = new Membership({ self: node(0, NodeStatus.ALIVE, 0), now: makeClock().now });
    expect(m.nextProbeTarget()).toBeUndefined();
  });
});

describe("Membership gossip dissemination (§9.5)", () => {
  it("emits freshest updates first and respects the per-update send budget", () => {
    const m = new Membership({
      self: node(0, NodeStatus.ALIVE, 0),
      now: makeClock().now,
      gossipMaxSends: 2,
    });
    m.apply(node(1, NodeStatus.ALIVE, 0));

    // The update for node 1 is gossiped at most gossipMaxSends times, then retired.
    expect(m.takeGossip(8).map((n) => n.nodeId[0])).toContain(1);
    expect(m.takeGossip(8).map((n) => n.nodeId[0])).toContain(1);
    expect(m.takeGossip(8).map((n) => n.nodeId[0])).not.toContain(1);
  });

  it("prefers a fresher update over an already-circulated one", () => {
    const m = new Membership({
      self: node(0, NodeStatus.ALIVE, 0),
      now: makeClock().now,
      gossipMaxSends: 5,
    });
    m.apply(node(1, NodeStatus.ALIVE, 0));
    m.takeGossip(1); // node 1 now has one send under its belt
    m.apply(node(2, NodeStatus.ALIVE, 0)); // fresher (zero sends)
    expect(m.takeGossip(1).map((n) => n.nodeId[0])).toEqual([2]);
  });
});
