import { describe, expect, it } from "vitest";
import { HlcClock, compareHlc, maxHlc, tickLocal, tickReceive, type Hlc } from "./hlc.js";

const hlc = (physical: bigint | number, logical: bigint | number): Hlc => ({
  physical: BigInt(physical),
  logical: BigInt(logical),
});

describe("compareHlc (§7.4 total order)", () => {
  it("orders by physical first", () => {
    expect(compareHlc(hlc(5, 99), hlc(6, 0))).toBe(-1);
    expect(compareHlc(hlc(6, 0), hlc(5, 99))).toBe(1);
  });

  it("breaks physical ties by logical", () => {
    expect(compareHlc(hlc(5, 1), hlc(5, 2))).toBe(-1);
    expect(compareHlc(hlc(5, 2), hlc(5, 1))).toBe(1);
  });

  it("returns 0 for equal physical and logical", () => {
    expect(compareHlc(hlc(5, 1), hlc(5, 1))).toBe(0);
  });

  it("compares as unsigned 64-bit (large values do not overflow)", () => {
    const big = hlc(18446744073709551615n, 0); // 2^64 - 1
    expect(compareHlc(big, hlc(0, 0))).toBe(1);
    expect(compareHlc(hlc(0, 0), big)).toBe(-1);
  });
});

describe("maxHlc", () => {
  it("returns the greater of two clocks", () => {
    expect(maxHlc(hlc(5, 1), hlc(5, 2))).toEqual(hlc(5, 2));
    expect(maxHlc(hlc(6, 0), hlc(5, 9))).toEqual(hlc(6, 0));
  });
});

describe("tickLocal (§7.3 local event)", () => {
  it("jumps to wall clock and resets logical when time advances", () => {
    expect(tickLocal(hlc(5, 7), 10n)).toEqual(hlc(10, 0));
  });

  it("bumps logical when wall clock has not advanced", () => {
    expect(tickLocal(hlc(5, 7), 5n)).toEqual(hlc(5, 8));
    expect(tickLocal(hlc(5, 7), 3n)).toEqual(hlc(5, 8));
  });
});

describe("tickReceive (§7.3 merge update)", () => {
  it("uses wall clock and resets logical when it is strictly greatest", () => {
    expect(tickReceive(hlc(5, 9), hlc(6, 4), 10n)).toEqual(hlc(10, 0));
  });

  it("takes max logical + 1 when local and observed physical tie and lead", () => {
    expect(tickReceive(hlc(7, 2), hlc(7, 5), 3n)).toEqual(hlc(7, 6));
  });

  it("bumps local logical when local physical leads", () => {
    expect(tickReceive(hlc(9, 3), hlc(6, 4), 3n)).toEqual(hlc(9, 4));
  });

  it("bumps observed logical when observed physical leads", () => {
    expect(tickReceive(hlc(6, 4), hlc(9, 3), 3n)).toEqual(hlc(9, 4));
  });
});

describe("HlcClock (stateful wrapper)", () => {
  it("is monotonic across local ticks within the same millisecond", () => {
    const clock = new HlcClock(() => 100n);
    const a = clock.tick();
    const b = clock.tick();
    expect(compareHlc(b, a)).toBe(1);
  });

  it("never moves backward when wall clock steps back (NTP safety §7.5)", () => {
    let t = 100n;
    const clock = new HlcClock(() => t);
    const before = clock.tick();
    t = 50n; // wall clock stepped backward
    const after = clock.tick();
    expect(compareHlc(after, before)).toBe(1);
    expect(after.physical).toBe(100n);
  });

  it("dominates any observed clock after receive (read-your-writes §7.5)", () => {
    const clock = new HlcClock(() => 10n);
    const observed = hlc(999, 5);
    clock.receive(observed);
    const next = clock.tick();
    expect(compareHlc(next, observed)).toBe(1);
  });

  it("load advances the clock against loaded state (§7.3)", () => {
    const clock = new HlcClock(() => 10n);
    clock.load(hlc(500, 2));
    expect(compareHlc(clock.current(), hlc(500, 2))).toBe(1);
  });
});
