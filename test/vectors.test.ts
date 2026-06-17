import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compareHlc, tickLocal, tickReceive, type Hlc } from "../src/hlc.js";
import { merge } from "../src/merge.js";
import { compareWriter, typeIdToUuid, uuidToTypeId } from "../src/node-id.js";
import type { Entry, Store } from "../src/store.js";

/**
 * Conformance harness for the language-neutral test vectors (§16.3). These JSON
 * files are the executable spec: this TypeScript implementation passes them, and
 * every future-language port MUST pass the *same* files. Any cross-language
 * divergence localizes here instantly.
 */

function load(name: string): any {
  return JSON.parse(readFileSync(new URL(`../vectors/${name}`, import.meta.url), "utf8"));
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function parseHlc(o: { physical: string; logical: string }): Hlc {
  return { physical: BigInt(o.physical), logical: BigInt(o.logical) };
}

function hlcToWire(h: Hlc): { physical: string; logical: string } {
  return { physical: h.physical.toString(), logical: h.logical.toString() };
}

function parseEntry(o: any): Entry {
  return {
    value: hexToBytes(o.value),
    deleted: o.deleted,
    hlc: parseHlc(o.hlc),
    writer: hexToBytes(o.writer),
  };
}

function parseStore(entries: any[]): Store {
  return new Map(entries.map((e) => [e.key, parseEntry(e)]));
}

/** Order-independent, language-neutral normal form for a store. */
function normalizeStore(store: Store): unknown[] {
  return [...store.entries()]
    .map(([key, e]) => ({
      key,
      value: bytesToHex(e.value),
      deleted: e.deleted,
      hlc: hlcToWire(e.hlc),
      writer: bytesToHex(e.writer),
    }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

describe("vectors/hlc-compare.json (§7.4)", () => {
  for (const c of load("hlc-compare.json").cases) {
    it(c.name, () => {
      expect(compareHlc(parseHlc(c.a), parseHlc(c.b))).toBe(c.expected);
    });
  }
});

describe("vectors/hlc-update.json (§7.3)", () => {
  for (const c of load("hlc-update.json").cases) {
    it(c.name, () => {
      const result =
        c.op === "local"
          ? tickLocal(parseHlc(c.clock), BigInt(c.now))
          : tickReceive(parseHlc(c.clock), parseHlc(c.observed), BigInt(c.now));
      expect(hlcToWire(result)).toEqual(c.expected);
    });
  }
});

describe("vectors/merge.json (§6.4)", () => {
  for (const c of load("merge.json").cases) {
    it(c.name, () => {
      const a = parseStore(c.a);
      const b = parseStore(c.b);
      const expected = normalizeStore(parseStore(c.expected));
      expect(normalizeStore(merge(a, b))).toEqual(expected);
      // Merge MUST be commutative (§5.2).
      expect(normalizeStore(merge(b, a))).toEqual(expected);
    });
  }
});

describe("vectors/node-id.json (§8)", () => {
  const data = load("node-id.json");
  for (const c of data.typeid) {
    it(`typeid: ${c.name} encodes`, () => {
      expect(uuidToTypeId(hexToBytes(c.uuidHex))).toBe(c.typeid);
    });
    it(`typeid: ${c.name} decodes`, () => {
      expect(bytesToHex(typeIdToUuid(c.typeid))).toBe(c.uuidHex);
    });
  }
  for (const c of data.writerCompare) {
    it(`writerCompare: ${c.name}`, () => {
      expect(compareWriter(hexToBytes(c.a), hexToBytes(c.b))).toBe(c.expected);
    });
  }
});
