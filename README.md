# Syntony

> A shared object any instance of your app can read and write instantly, which
> syncs itself across the fleet with no server to run.

**Syntony** is an embedded, decentralized, in-process shared-state primitive.
An application imports it as an object, calls `get` / `set` / `delete`, and the
state is transparently replicated across every running instance of that
application over the network. There is **no central server and no single point
of failure** — every instance is an equal peer.

The data is small, fully replicated, in-memory, and read-heavy. Reads are local
and instant. Writes are local and never block; they propagate in the background.
The cluster converges without coordination.

## Status

This package implements the **deterministic core** of the
[specification](../spec.md): the CRDT replication engine, Hybrid Logical Clock
versioning, node identity, and the SWIM-style membership state machine. These
are the novel, hard pieces — built test-first and exercised by language-neutral
test vectors (`vectors/`) so future ports (Go, Python) can prove byte-for-byte
agreement against the same files.

Live gRPC transport wiring sits behind the `Transport` interface and is the next
phase; everything that determines correctness — merge, HLC ordering, the
membership state machine — is pure, injected, and fully tested here.

## Correctness model

Syntony is **AP** (available + partition-tolerant), not CP. Any instance can
write; a partitioned instance keeps working; copies converge via a
state-/delta-based CRDT whose merge is a join over a semilattice — commutative,
associative, and idempotent. Conflicts resolve **Last-Write-Wins by Hybrid
Logical Clock**, with the originating node id as a deterministic tie-break.
Deletes are tombstones, never key removal.

See [`../spec.md`](../spec.md) for the normative specification.

## What's in the box

| Module | Spec | Responsibility |
|---|---|---|
| `hlc` | §7 | Hybrid Logical Clock: BigInt representation, total-order comparison, event/merge update rules |
| `node-id` | §8 | UUIDv7 identity, TypeID (`node_…`) encoding, unsigned big-endian writer tie-break, deterministic mnemonic label |
| `store` / `merge` | §6 | `Entry`, the `winner` resolution, pointwise CRDT merge, deltas, tombstones |
| `engine` | §10, §14 | Local KV engine: `get`/`set`/`delete`, delta dissemination, digest anti-entropy, introspection |
| `membership` | §9 | SWIM-style state machine: incarnation precedence, round-robin probe selection, suspicion → confirm |

## License

Apache-2.0. The patent grant is the deciding factor over MIT for embeddable
infrastructure.
