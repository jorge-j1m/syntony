import { ADJECTIVES, NOUNS } from "./words.js";

/**
 * Node identity (§8).
 *
 * Each node has one identity value, a 128-bit UUIDv7, generated once. It is
 * carried as the 16 raw bytes inside `Entry.writer` (compact, byte-exact merge)
 * and rendered for humans as a TypeID with the `node_` prefix (§8.1).
 */
export const NODE_ID_BYTES = 16;

const PREFIX = "node";
const SUFFIX_LENGTH = 26;

/** Crockford base32 alphabet (lowercase), excluding i, l, o, u. */
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

const DECODE = buildDecodeTable(ALPHABET);

function buildDecodeTable(alphabet: string): Int16Array {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < alphabet.length; i++) {
    table[alphabet.charCodeAt(i)] = i;
  }
  return table;
}

export interface UuidV7Source {
  /** Current wall-clock time in integer milliseconds since the Unix epoch. */
  now: () => bigint;
  /** A source of `n` cryptographically-random bytes. */
  randomBytes: (n: number) => Uint8Array;
}

function bytesToBigIntBE(bytes: Uint8Array): bigint {
  let value = 0n;
  for (const b of bytes) value = (value << 8n) | BigInt(b);
  return value;
}

/**
 * Encode 16 bytes as the 26-character Crockford-base32 TypeID suffix (§8.1).
 * The 128 bits are chunked big-endian, MSB first, into 26 groups of 5 bits
 * (the leading group is the top 3 bits, so the first character is always 0–7).
 */
export function encodeBase32(bytes: Uint8Array): string {
  if (bytes.length !== NODE_ID_BYTES) {
    throw new Error(`node id must be ${NODE_ID_BYTES} bytes, got ${bytes.length}`);
  }
  const value = bytesToBigIntBE(bytes);
  let out = "";
  for (let i = 0; i < SUFFIX_LENGTH; i++) {
    const shift = BigInt(5 * (SUFFIX_LENGTH - 1 - i));
    out += ALPHABET[Number((value >> shift) & 31n)];
  }
  return out;
}

/** Inverse of {@link encodeBase32}; strict — rejects any non-alphabet input. */
export function decodeBase32(suffix: string): Uint8Array {
  if (suffix.length !== SUFFIX_LENGTH) {
    throw new Error(`TypeID suffix must be ${SUFFIX_LENGTH} characters`);
  }
  let value = 0n;
  for (let i = 0; i < SUFFIX_LENGTH; i++) {
    const code = suffix.charCodeAt(i);
    const digit = code < 128 ? DECODE[code]! : -1;
    if (digit < 0) {
      throw new Error(`invalid base32 character ${JSON.stringify(suffix[i])}`);
    }
    // The leading character carries only 3 meaningful bits; a value > 7 would
    // overflow 128 bits and cannot be a valid encoding.
    if (i === 0 && digit > 7) {
      throw new Error("TypeID suffix overflows 128 bits");
    }
    value = (value << 5n) | BigInt(digit);
  }
  const out = new Uint8Array(NODE_ID_BYTES);
  for (let i = NODE_ID_BYTES - 1; i >= 0; i--) {
    out[i] = Number(value & 0xffn);
    value >>= 8n;
  }
  return out;
}

/** Render raw id bytes as `node_<suffix>` (§8.1). */
export function uuidToTypeId(bytes: Uint8Array): string {
  return `${PREFIX}_${encodeBase32(bytes)}`;
}

/** Parse a `node_<suffix>` TypeID back to its 16 raw bytes (§8.1). */
export function typeIdToUuid(typeid: string): Uint8Array {
  const underscore = typeid.indexOf("_");
  if (underscore < 0) {
    throw new Error("TypeID is missing its prefix separator");
  }
  const prefix = typeid.slice(0, underscore);
  if (prefix !== PREFIX) {
    throw new Error(`expected prefix ${JSON.stringify(PREFIX)}, got ${JSON.stringify(prefix)}`);
  }
  return decodeBase32(typeid.slice(underscore + 1));
}

/**
 * Generate a UUIDv7 (§8.1): 48-bit big-endian millisecond timestamp, version
 * nibble 7, RFC 4122 variant bits `10`, and 74 random bits. The clock and RNG
 * are injected so generation is deterministic under test.
 */
export function generateUuidV7(source: UuidV7Source): Uint8Array {
  const id = new Uint8Array(NODE_ID_BYTES);
  let ms = source.now() & 0xffffffffffffn; // low 48 bits
  for (let i = 5; i >= 0; i--) {
    id[i] = Number(ms & 0xffn);
    ms >>= 8n;
  }
  const random = source.randomBytes(10);
  id.set(random.subarray(0, 10), 6);
  id[6] = (id[6]! & 0x0f) | 0x70; // version 7
  id[8] = (id[8]! & 0x3f) | 0x80; // variant 0b10
  return id;
}

/** Extract the 48-bit millisecond timestamp embedded in a UUIDv7 (§8.1). */
export function uuidV7TimestampMs(bytes: Uint8Array): bigint {
  let ms = 0n;
  for (let i = 0; i < 6; i++) ms = (ms << 8n) | BigInt(bytes[i]!);
  return ms;
}

/**
 * The LWW tie-break (§8.3): compare two writer ids as unsigned, big-endian,
 * lexicographic bytes (memcmp semantics). Returns -1, 0, or +1; higher wins.
 */
export function compareWriter(a: Uint8Array, b: Uint8Array): -1 | 0 | 1 {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  }
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  return 0;
}

function fnv1a32(bytes: Uint8Array): number {
  let h = 0x811c9dc5;
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function xorshift32(x: number): number {
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return x >>> 0;
}

/**
 * Deterministic three-word mnemonic label for a node id (§8.4). Same id always
 * yields the same `adjective-adjective-noun` slug, so the auto-name is stable
 * across the node's life with zero extra storage. Display-only.
 */
export function mnemonicLabel(id: Uint8Array): string {
  const h0 = fnv1a32(id);
  const h1 = xorshift32(h0);
  const h2 = xorshift32(h1);
  const adj1 = ADJECTIVES[h0 % ADJECTIVES.length]!;
  const adj2 = ADJECTIVES[h1 % ADJECTIVES.length]!;
  const noun = NOUNS[h2 % NOUNS.length]!;
  return `${adj1}-${adj2}-${noun}`;
}
