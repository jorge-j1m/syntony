/**
 * Hybrid Logical Clock (§7).
 *
 * Versioning that stays monotonic and causally sensible under modest clock
 * skew. The clock is two explicit unsigned-64-bit fields — never a packed
 * integer — so the comparison is transparently identical across languages, and
 * both fields are `bigint` so a 64-bit-native peer (e.g. Go) cannot desync us
 * via the float64 trap (§7.2).
 */
export interface Hlc {
  /** Integer milliseconds since the Unix epoch (UTC), as an unsigned 64-bit value. */
  readonly physical: bigint;
  /** Monotonic counter; resets to 0 when `physical` advances. Unsigned 64-bit. */
  readonly logical: bigint;
}

/**
 * Total order over `(physical, logical)` (§7.4). Returns -1, 0, or +1.
 * Both fields are compared as unsigned integers.
 */
export function compareHlc(a: Hlc, b: Hlc): -1 | 0 | 1 {
  if (a.physical !== b.physical) return a.physical < b.physical ? -1 : 1;
  if (a.logical !== b.logical) return a.logical < b.logical ? -1 : 1;
  return 0;
}

/** The greater of two clocks under {@link compareHlc}; ties return `a`. */
export function maxHlc(a: Hlc, b: Hlc): Hlc {
  return compareHlc(a, b) >= 0 ? a : b;
}

/**
 * Local-event update (§7.3): every `set` / `delete` advances the clock and the
 * returned value is the stamp attached to the write.
 */
export function tickLocal(clock: Hlc, nowMs: bigint): Hlc {
  if (nowMs > clock.physical) return { physical: nowMs, logical: 0n };
  return { physical: clock.physical, logical: clock.logical + 1n };
}

/**
 * Merge update (§7.3): advance the clock once against the maximum HLC observed
 * in an incoming batch. `max(clock.p, observed.p, now)` guarantees the clock
 * cannot move backward (NTP step-back safety, §7.5).
 */
export function tickReceive(clock: Hlc, observed: Hlc, nowMs: bigint): Hlc {
  const newP = maxBig(maxBig(clock.physical, observed.physical), nowMs);
  let newL: bigint;
  if (newP === clock.physical && newP === observed.physical) {
    newL = maxBig(clock.logical, observed.logical) + 1n;
  } else if (newP === clock.physical) {
    newL = clock.logical + 1n;
  } else if (newP === observed.physical) {
    newL = observed.logical + 1n;
  } else {
    newL = 0n; // wall clock is strictly greatest
  }
  return { physical: newP, logical: newL };
}

function maxBig(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

/**
 * Stateful HLC for a single node. Holds the current clock and an injected
 * wall-clock source (`now`, returning integer ms). Injecting the clock keeps
 * the protocol logic deterministic and testable.
 */
export class HlcClock {
  #clock: Hlc;
  readonly #now: () => bigint;

  constructor(now: () => bigint, initial: Hlc = { physical: 0n, logical: 0n }) {
    this.#now = now;
    this.#clock = initial;
  }

  /** The current clock value without advancing it. */
  current(): Hlc {
    return this.#clock;
  }

  /** Advance for a local event and return the stamp for the write (§7.3). */
  tick(): Hlc {
    this.#clock = tickLocal(this.#clock, this.#now());
    return this.#clock;
  }

  /** Advance against the maximum HLC observed in a received batch (§7.3). */
  receive(observed: Hlc): Hlc {
    this.#clock = tickReceive(this.#clock, observed, this.#now());
    return this.#clock;
  }

  /**
   * Advance against loaded state on peer sync or backstop load (§7.3). Same rule
   * as {@link receive}; guarantees no read-your-writes regression after restart.
   */
  load(observed: Hlc): Hlc {
    return this.receive(observed);
  }
}
