import { randomBytes as cryptoRandomBytes } from "node:crypto";
import { CrdtEngine, type EntryInfo } from "./engine.js";
import { Membership, NodeStatus, type NodeState } from "./membership.js";
import { generateUuidV7, mnemonicLabel, uuidToTypeId } from "./node-id.js";
import type { Store } from "./store.js";

export interface SyntonyOptions {
  /** A fixed 16-byte node id; a UUIDv7 is generated if omitted (§8). */
  nodeId?: Uint8Array;
  /** Human label; defaults to the id-seeded mnemonic (§8.4). */
  label?: string;
  /** host:port this node advertises to peers. */
  grpcAddress?: string;
  /** Wall-clock source in integer milliseconds; defaults to `Date.now`. */
  now?: () => bigint;
  /** Random byte source; defaults to Node's crypto. */
  randomBytes?: (n: number) => Uint8Array;
  /** State to load on start (peer sync or backstop, §10.3, §13). */
  initial?: Store;
}

/**
 * The embedded Syntony node — the public API (§14). It composes node identity
 * (§8), the CRDT replication engine (§6, §10), and the SWIM membership state
 * machine (§9) into a single object the host application holds.
 *
 * Reads are local and instant; writes are local, never block, and propagate in
 * the background once a transport is attached. The `engine` and `membership`
 * members are exposed so a transport can drive replication and gossip without
 * the node reaching out to the network itself.
 */
export class Syntony {
  /** This node's 16-byte identity. */
  readonly nodeId: Uint8Array;
  /** Rendered `node_…` identity. */
  readonly typeId: string;
  /** Human-readable label (§8.4). */
  readonly label: string;
  /** The replication engine (transport-facing). */
  readonly engine: CrdtEngine;
  /** The membership state machine (transport-facing). */
  readonly membership: Membership;

  constructor(opts: SyntonyOptions = {}) {
    const now = opts.now ?? (() => BigInt(Date.now()));
    const randomBytes = opts.randomBytes ?? ((n) => cryptoRandomBytes(n));

    this.nodeId = opts.nodeId ?? generateUuidV7({ now, randomBytes });
    this.typeId = uuidToTypeId(this.nodeId);
    this.label = opts.label ?? mnemonicLabel(this.nodeId);

    this.engine = new CrdtEngine({ selfId: this.nodeId, now, initial: opts.initial });

    const self: NodeState = {
      nodeId: this.nodeId,
      typeIdStr: this.typeId,
      label: this.label,
      grpcAddress: opts.grpcAddress ?? "",
      status: NodeStatus.ALIVE,
      incarnation: 0n,
    };
    this.membership = new Membership({ self, now });
  }

  /** Local, instant read; absent if missing or tombstoned (§14). */
  get(key: string): Uint8Array | undefined {
    return this.engine.get(key);
  }

  /** Local write; non-blocking, propagates in the background (§14). */
  set(key: string, value: Uint8Array): void {
    this.engine.set(key, value);
  }

  /** Tombstone write (§6.3). */
  delete(key: string): void {
    this.engine.delete(key);
  }

  /** Whether a live value exists for the key. */
  has(key: string): boolean {
    return this.engine.has(key);
  }

  /** Live (non-tombstoned) keys. */
  keys(): string[] {
    return this.engine.keys();
  }

  /** Per-key introspection: version, writer, tombstone state (§14). */
  inspect(key: string): EntryInfo | undefined {
    return this.engine.inspect(key);
  }

  /** Current member list, including self (§14). */
  members(): NodeState[] {
    return this.membership.members();
  }

  /** This node's own membership record. */
  self(): NodeState {
    return this.membership.self;
  }
}
