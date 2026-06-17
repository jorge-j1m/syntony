import type { Syntony } from "./syntony.js";

/**
 * An in-process transport hub connecting multiple Syntony nodes within one
 * process. It models the gRPC mesh deterministically — no sockets — by driving
 * the same paths the real transport will: eager delta dissemination (Path A,
 * §10.1), digest-then-delta anti-entropy (Path B, §10.2), and SWIM membership
 * exchange (§9). Useful for tests and single-process multi-instance setups; the
 * gRPC transport satisfies the same role across the network.
 *
 * Because the engine merge is idempotent and commutative, the order in which
 * this hub delivers deltas does not affect the converged result.
 */
export class MemoryHub {
  readonly #nodes: Syntony[] = [];

  /** Connect one or more nodes to the hub. */
  register(...nodes: Syntony[]): void {
    for (const node of nodes) {
      if (!this.#nodes.includes(node)) this.#nodes.push(node);
    }
  }

  /**
   * Seed-based join (§9.7): the joining node contacts a seed, the seed learns
   * the joiner, and the joiner receives the seed's full member list.
   */
  join(joining: Syntony, seed: Syntony): void {
    this.register(joining, seed);
    seed.membership.apply(joining.self());
    for (const member of seed.membership.members()) {
      joining.membership.apply(member);
    }
  }

  /**
   * Path A — drain every node's queued local writes and deliver each batch to
   * all other nodes (§10.1).
   */
  disseminate(): void {
    for (const source of this.#nodes) {
      const delta = source.engine.drainOutbound();
      if (delta.size === 0) continue;
      for (const target of this.#nodes) {
        if (target !== source) target.engine.applyRemote(delta);
      }
    }
  }

  /**
   * Path B — reconcile every pair of nodes via a bidirectional digest/diff
   * exchange (§10.2), healing anything the eager path missed.
   */
  antiEntropy(): void {
    for (let i = 0; i < this.#nodes.length; i++) {
      for (let j = i + 1; j < this.#nodes.length; j++) {
        const a = this.#nodes[i]!;
        const b = this.#nodes[j]!;
        a.engine.applyRemote(b.engine.diffAgainst(a.engine.digest()));
        b.engine.applyRemote(a.engine.diffAgainst(b.engine.digest()));
      }
    }
  }

  /** Flood membership records across the cluster until every view agrees (§9.5). */
  gossipMembership(): void {
    const all = this.#nodes.flatMap((node) => node.membership.members());
    for (const node of this.#nodes) {
      for (const state of all) node.membership.apply(state);
    }
  }

  /** Run both replication paths and membership gossip to a fixed point (tests). */
  converge(): void {
    this.disseminate();
    this.antiEntropy();
    this.gossipMembership();
  }
}
