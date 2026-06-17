/**
 * Syntony — an embedded, decentralized, in-process shared-state primitive.
 *
 * Public entry point. The headline type is {@link Syntony}; the lower-level
 * modules are exported so consumers (e.g. the flag product) and alternative
 * transports can build on the primitives directly.
 */

// Public node API (§14)
export { Syntony, type SyntonyOptions } from "./syntony.js";

// In-process transport (§11 seam)
export { MemoryHub } from "./transport.js";

// Data model & merge (§6)
export type { Entry, Store, Delta } from "./store.js";
export { winner, merge, mergeInto } from "./merge.js";

// CRDT engine (§10, §14)
export { CrdtEngine, type EngineOptions, type EntryInfo } from "./engine.js";

// Hybrid Logical Clock (§7)
export {
  HlcClock,
  compareHlc,
  maxHlc,
  tickLocal,
  tickReceive,
  type Hlc,
} from "./hlc.js";

// Node identity (§8)
export {
  NODE_ID_BYTES,
  generateUuidV7,
  uuidToTypeId,
  typeIdToUuid,
  encodeBase32,
  decodeBase32,
  compareWriter,
  mnemonicLabel,
  uuidV7TimestampMs,
  type UuidV7Source,
} from "./node-id.js";

// Membership (§9)
export {
  Membership,
  NodeStatus,
  supersedes,
  type NodeState,
  type MembershipOptions,
} from "./membership.js";
