/**
 * SWIM-style membership and failure detection (§9), the transport-agnostic state
 * machine. It owns the weakly-consistent member list, the suspicion lifecycle
 * with incarnation numbers, round-robin probe-target selection, and the
 * infection-style dissemination buffer. A transport drives it: it feeds in
 * `apply`/`suspect`/`tick` and reads out `nextProbeTarget`/`takeGossip`, but the
 * module itself performs no I/O.
 */
export enum NodeStatus {
  ALIVE = 0,
  SUSPECT = 1,
  FAILED = 2,
  LEFT = 3,
}

export interface NodeState {
  /** 16 raw bytes (§8). */
  nodeId: Uint8Array;
  /** `node_…` display form. */
  typeIdStr: string;
  /** Human label (§8.4). */
  label: string;
  /** host:port of the peer's gRPC server. */
  grpcAddress: string;
  status: NodeStatus;
  /** Per-member counter, incrementable only by that member (§9.4). */
  incarnation: bigint;
}

export interface MembershipOptions {
  self: NodeState;
  /** Wall-clock source in integer milliseconds (injected for determinism). */
  now: () => bigint;
  /** [0,1) source for probe insertion and reshuffle; defaults to Math.random. */
  random?: () => number;
  /** SUSPECT → FAILED delay (§9.1). */
  suspicionTimeoutMs?: bigint;
  /** Per-update gossip send budget (~λ·log(N), §9.5). */
  gossipMaxSends?: number;
}

function isTerminal(status: NodeStatus): boolean {
  return status === NodeStatus.FAILED || status === NodeStatus.LEFT;
}

/**
 * Whether an incoming membership message should replace the current local
 * record (§9.4):
 *  - `Alive(i)` overrides `Suspect(j)` and `Alive(j)` for `j < i`.
 *  - `Suspect(i)` overrides `Suspect(j)` for `j < i` and `Alive(j)` for `j ≤ i`.
 *  - `Confirm` (FAILED) / LEFT override any active record regardless of incarnation.
 *  - A terminal record is final.
 */
export function supersedes(incoming: NodeState, current: NodeState): boolean {
  if (isTerminal(current.status)) return false;
  if (isTerminal(incoming.status)) return true;
  const i = incoming.incarnation;
  const j = current.incarnation;
  if (incoming.status === NodeStatus.ALIVE) return i > j;
  // incoming SUSPECT
  if (current.status === NodeStatus.ALIVE) return i >= j;
  return i > j;
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

interface GossipItem {
  state: NodeState;
  sends: number;
}

export class Membership {
  /** This node's own record; its incarnation rises on self-refutation. */
  readonly self: NodeState;

  readonly #now: () => bigint;
  readonly #random: () => number;
  readonly #suspicionTimeoutMs: bigint;
  readonly #gossipMaxSends: number;

  readonly #members = new Map<string, NodeState>();
  readonly #suspectedAt = new Map<string, bigint>();
  readonly #ring: string[] = [];
  #cursor = 0;
  readonly #gossip = new Map<string, GossipItem>();
  readonly #selfKey: string;

  constructor(opts: MembershipOptions) {
    this.self = opts.self;
    this.#selfKey = hex(opts.self.nodeId);
    this.#now = opts.now;
    this.#random = opts.random ?? Math.random;
    this.#suspicionTimeoutMs = opts.suspicionTimeoutMs ?? 3000n;
    this.#gossipMaxSends = opts.gossipMaxSends ?? 8;
  }

  /**
   * Apply an incoming membership update (from a Join response or piggybacked
   * gossip). Returns whether local state changed. Updates about self are
   * refuted (§9.4); others are accepted only if they supersede the local record.
   */
  apply(update: NodeState): boolean {
    const key = hex(update.nodeId);
    if (key === this.#selfKey) return this.#refuteSelf(update);

    const current = this.#members.get(key);
    if (current !== undefined && !supersedes(update, current)) return false;

    this.#members.set(key, update);
    this.#onMemberChanged(key, update);
    return true;
  }

  #refuteSelf(update: NodeState): boolean {
    // We never accept a suspicion or death about ourselves: bump our own
    // incarnation past the accuser's and re-assert ALIVE (§9.4).
    if (update.status === NodeStatus.ALIVE) return false;
    const bumped = (this.self.incarnation > update.incarnation
      ? this.self.incarnation
      : update.incarnation) + 1n;
    this.self.incarnation = bumped;
    this.self.status = NodeStatus.ALIVE;
    this.#bufferGossip(this.self);
    return true;
  }

  #onMemberChanged(key: string, state: NodeState): void {
    if (state.status === NodeStatus.SUSPECT) {
      if (!this.#suspectedAt.has(key)) this.#suspectedAt.set(key, this.#now());
      this.#insertIntoRing(key);
    } else if (state.status === NodeStatus.ALIVE) {
      this.#suspectedAt.delete(key);
      this.#insertIntoRing(key);
    } else {
      this.#suspectedAt.delete(key);
      this.#removeFromRing(key);
    }
    this.#bufferGossip(state);
  }

  /** Look up a member (or self) by id. */
  get(nodeId: Uint8Array): NodeState | undefined {
    const key = hex(nodeId);
    if (key === this.#selfKey) return this.self;
    return this.#members.get(key);
  }

  /** Every known record, including self. */
  members(): NodeState[] {
    return [this.self, ...this.#members.values()];
  }

  /** Records currently ALIVE, including self. */
  aliveMembers(): NodeState[] {
    return this.members().filter((n) => n.status === NodeStatus.ALIVE);
  }

  /**
   * Mark a member SUSPECT from a failed direct+indirect probe (§9.3). Only an
   * ALIVE member can be suspected. Starts the suspicion timer.
   */
  suspect(nodeId: Uint8Array): boolean {
    const key = hex(nodeId);
    const current = this.#members.get(key);
    if (current === undefined || current.status !== NodeStatus.ALIVE) return false;
    const suspected: NodeState = { ...current, status: NodeStatus.SUSPECT };
    this.#members.set(key, suspected);
    this.#suspectedAt.set(key, this.#now());
    this.#bufferGossip(suspected);
    return true;
  }

  /**
   * Promote any SUSPECT whose suspicion timer has expired to FAILED (a Confirm,
   * §9.4) and return those confirmations for dissemination.
   */
  tick(): NodeState[] {
    const now = this.#now();
    const confirms: NodeState[] = [];
    for (const [key, at] of this.#suspectedAt) {
      const current = this.#members.get(key);
      if (current === undefined || current.status !== NodeStatus.SUSPECT) {
        this.#suspectedAt.delete(key);
        continue;
      }
      if (now - at >= this.#suspicionTimeoutMs) {
        const failed: NodeState = { ...current, status: NodeStatus.FAILED };
        this.#members.set(key, failed);
        this.#suspectedAt.delete(key);
        this.#removeFromRing(key);
        this.#bufferGossip(failed);
        confirms.push(failed);
      }
    }
    return confirms;
  }

  /**
   * The next probe target in round-robin order (§9.6). New members are inserted
   * at a uniformly random position; the ring is reshuffled at the end of each
   * full traversal, bounding worst-case time-to-detection to ≤ 2N periods.
   */
  nextProbeTarget(): NodeState | undefined {
    while (this.#ring.length > 0) {
      if (this.#cursor >= this.#ring.length) {
        this.#shuffle(this.#ring);
        this.#cursor = 0;
      }
      const key = this.#ring[this.#cursor]!;
      const member = this.#members.get(key);
      if (member === undefined || isTerminal(member.status)) {
        this.#removeFromRing(key);
        continue;
      }
      this.#cursor++;
      return member;
    }
    return undefined;
  }

  /**
   * Take up to `limit` membership updates to piggyback on an outgoing RPC (§9.5).
   * Freshest updates (lowest send count) are preferred; each returned update's
   * count is incremented, and updates that exhaust the send budget are retired.
   */
  takeGossip(limit: number): NodeState[] {
    const items = [...this.#gossip.entries()].sort(
      (a, b) => a[1].sends - b[1].sends,
    );
    const out: NodeState[] = [];
    for (const [key, item] of items) {
      if (out.length >= limit) break;
      out.push(item.state);
      item.sends++;
      if (item.sends >= this.#gossipMaxSends) this.#gossip.delete(key);
    }
    return out;
  }

  #bufferGossip(state: NodeState): void {
    this.#gossip.set(hex(state.nodeId), { state, sends: 0 });
  }

  #insertIntoRing(key: string): void {
    if (this.#ring.includes(key)) return;
    const pos = Math.floor(this.#random() * (this.#ring.length + 1));
    this.#ring.splice(pos, 0, key);
  }

  #removeFromRing(key: string): void {
    const idx = this.#ring.indexOf(key);
    if (idx < 0) return;
    this.#ring.splice(idx, 1);
    if (idx < this.#cursor) this.#cursor--;
  }

  #shuffle(arr: string[]): void {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.#random() * (i + 1));
      [arr[i], arr[j]] = [arr[j]!, arr[i]!];
    }
  }
}
