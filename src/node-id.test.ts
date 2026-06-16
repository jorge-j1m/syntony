import { describe, expect, it } from "vitest";
import {
  NODE_ID_BYTES,
  compareWriter,
  decodeBase32,
  encodeBase32,
  generateUuidV7,
  mnemonicLabel,
  typeIdToUuid,
  uuidToTypeId,
  uuidV7TimestampMs,
} from "./node-id.js";

// Canonical TypeID test vector (matches the spec's §8.1 example and the
// upstream TypeID conformance suite): this exact UUIDv7 encodes to this suffix.
const GOLDEN_BYTES = Uint8Array.from([
  0x01, 0x89, 0x0a, 0x5d, 0xac, 0x96, 0x77, 0x4b, 0xbc, 0xce, 0xb3, 0x02, 0x09,
  0x9a, 0x80, 0x57,
]);
const GOLDEN_SUFFIX = "01h455vb4pex5vsknk084sn02q";

describe("base32 codec (§8.1 Crockford, TypeID conformance)", () => {
  it("encodes the canonical UUIDv7 to the canonical suffix", () => {
    expect(encodeBase32(GOLDEN_BYTES)).toBe(GOLDEN_SUFFIX);
  });

  it("decodes the canonical suffix back to the canonical bytes", () => {
    expect(decodeBase32(GOLDEN_SUFFIX)).toEqual(GOLDEN_BYTES);
  });

  it("round-trips arbitrary 16-byte ids", () => {
    const bytes = Uint8Array.from(
      Array.from({ length: 16 }, (_, i) => (i * 37 + 11) & 0xff),
    );
    expect(decodeBase32(encodeBase32(bytes))).toEqual(bytes);
  });

  it("always produces a 26-character suffix", () => {
    expect(encodeBase32(GOLDEN_BYTES)).toHaveLength(26);
    expect(encodeBase32(new Uint8Array(16))).toHaveLength(26);
  });
});

describe("uuidToTypeId / typeIdToUuid (§8)", () => {
  it("renders the node_ prefixed TypeID", () => {
    expect(uuidToTypeId(GOLDEN_BYTES)).toBe(`node_${GOLDEN_SUFFIX}`);
  });

  it("parses a node_ TypeID back to raw bytes", () => {
    expect(typeIdToUuid(`node_${GOLDEN_SUFFIX}`)).toEqual(GOLDEN_BYTES);
  });

  it("rejects a wrong prefix", () => {
    expect(() => typeIdToUuid(`cluster_${GOLDEN_SUFFIX}`)).toThrow();
  });

  it("rejects a malformed suffix length", () => {
    expect(() => typeIdToUuid("node_abc")).toThrow();
  });

  it("rejects characters outside the Crockford alphabet", () => {
    // 'u' and 'l'/'i'/'o' are excluded from Crockford base32.
    expect(() => decodeBase32("u1h455vb4pex5vsknk084sn02q")).toThrow();
  });
});

describe("generateUuidV7 (§8.1)", () => {
  const fixedNow = () => 0x01890a5dac96n; // 48-bit ms, matches GOLDEN timestamp
  const fixedRandom = (n: number) => new Uint8Array(n).fill(0xff);

  it("produces 16 bytes", () => {
    expect(generateUuidV7({ now: fixedNow, randomBytes: fixedRandom })).toHaveLength(
      NODE_ID_BYTES,
    );
  });

  it("sets the version nibble to 7", () => {
    const id = generateUuidV7({ now: fixedNow, randomBytes: fixedRandom });
    expect(id[6]! >> 4).toBe(0x7);
  });

  it("sets the RFC4122 variant bits to 0b10", () => {
    const id = generateUuidV7({ now: fixedNow, randomBytes: fixedRandom });
    expect(id[8]! >> 6).toBe(0b10);
  });

  it("embeds the injected millisecond timestamp in the leading 48 bits", () => {
    const id = generateUuidV7({ now: fixedNow, randomBytes: fixedRandom });
    expect(uuidV7TimestampMs(id)).toBe(0x01890a5dac96n);
  });
});

describe("compareWriter (§8.3 unsigned big-endian tie-break)", () => {
  it("returns 0 for identical ids", () => {
    expect(compareWriter(GOLDEN_BYTES, GOLDEN_BYTES.slice())).toBe(0);
  });

  it("treats bytes as unsigned (0xFF > 0x01)", () => {
    const high = new Uint8Array(16);
    high[0] = 0xff;
    const low = new Uint8Array(16);
    low[0] = 0x01;
    expect(compareWriter(high, low)).toBe(1);
    expect(compareWriter(low, high)).toBe(-1);
  });

  it("compares lexicographically big-endian (first differing byte decides)", () => {
    const a = new Uint8Array(16);
    const b = new Uint8Array(16);
    a[5] = 0x10;
    b[5] = 0x0f;
    b[15] = 0xff; // later byte must not override an earlier difference
    expect(compareWriter(a, b)).toBe(1);
  });
});

describe("mnemonicLabel (§8.4 deterministic three-word name)", () => {
  it("is stable for the same id", () => {
    expect(mnemonicLabel(GOLDEN_BYTES)).toBe(mnemonicLabel(GOLDEN_BYTES.slice()));
  });

  it("renders three lowercase words joined by hyphens", () => {
    expect(mnemonicLabel(GOLDEN_BYTES)).toMatch(/^[a-z]+-[a-z]+-[a-z]+$/);
  });

  it("differs for ids with different content", () => {
    const other = new Uint8Array(16).fill(0x42);
    expect(mnemonicLabel(GOLDEN_BYTES)).not.toBe(mnemonicLabel(other));
  });
});
