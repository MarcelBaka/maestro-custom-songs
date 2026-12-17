import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { buildZip, inspectZip, safeUnzip, unsafeEntryReason } from "../src/core/zip";

const b = (s: string) => new TextEncoder().encode(s);

/** fflate writes whatever names we give it, so it can produce hostile archives. */
function rawZip(names: string[]): Uint8Array {
  return zipSync(Object.fromEntries(names.map((n) => [n, b("x")])));
}

/** Marks every entry of a zip as a unix symlink by patching the central directory. */
function markSymlink(zip: Uint8Array): Uint8Array {
  const out = zip.slice();
  const dv = new DataView(out.buffer);
  for (let i = 0; i < out.length - 4; i++) {
    if (dv.getUint32(i, true) === 0x02014b50) {
      dv.setUint16(i + 4, (3 << 8) | 20, true);
      dv.setUint32(i + 38, (0o120777 << 16) >>> 0, true);
    }
  }
  return out;
}

describe("ZIP path safety (§5.1)", () => {
  const bad = [
    "../evil.json",
    "..\\evil.json",
    "/abs.json",
    "C:\\Windows\\x.json",
    "C:x.json",
    "dir/song.json",
    "song.json:ads",
    "CON.json",
    "nul",
    "lpt1.ogg",
    "trailing.json ",
    "trailing.json.",
    "evil.exe",
    "evil.dll",
    ".hidden.json",
    "a\u0000b.json",
    "q?.json",
  ];
  for (const name of bad) {
    it(`rejects ${JSON.stringify(name)}`, () => {
      expect(unsafeEntryReason(name)).toBeDefined();
    });
  }
  for (const name of ["song.json", "normal.beatmap.json", "audio.ogg", "cover.png", "Łódź.json"]) {
    it(`accepts ${name}`, () => expect(unsafeEntryReason(name)).toBeUndefined());
  }

  it("rejects archives with traversal entries before extracting", () => {
    expect(() => safeUnzip(rawZip(["song.json", "../../outside.json"]))).toThrow(/E_UNSAFE_PATH|unsafe ZIP/);
  });
  it("rejects directory entries", () => {
    const z = zipSync({ sub: { "song.json": b("{}") } });
    expect(inspectZip(z).issues.length).toBeGreaterThan(0);
  });
  it("rejects case-insensitive duplicates", () => {
    expect(inspectZip(rawZip(["song.json", "SONG.json"])).issues.some((i) => i.message.includes("duplicate"))).toBe(true);
  });
  it("rejects symlink entries", () => {
    const z = markSymlink(rawZip(["song.json"]));
    expect(inspectZip(z).issues.some((i) => i.message === "symbolic link")).toBe(true);
  });
  it("rejects too many entries", () => {
    const names = Array.from({ length: 65 }, (_, i) => `f${i}.json`);
    expect(inspectZip(rawZip(names)).issues.some((i) => i.message.startsWith("too many"))).toBe(true);
  });
  it("rejects compression bombs by ratio", () => {
    const z = zipSync({ "big.json": [new Uint8Array(20 * 1024 * 1024), { level: 9 }] });
    expect(inspectZip(z).issues.some((i) => i.message.includes("ratio"))).toBe(true);
  });
  it("rejects non-zip data", () => {
    expect(() => safeUnzip(b("hello"))).toThrow();
  });
  it("round-trips a deterministic zip", () => {
    const files = new Map([["song.json", b("{}")], ["audio.wav", b("RIFF")]]);
    const z1 = buildZip(files);
    const z2 = buildZip(new Map([...files].reverse()));
    expect(Buffer.from(z1).equals(Buffer.from(z2))).toBe(true);
    expect([...safeUnzip(z1).keys()].sort()).toEqual(["audio.wav", "song.json"]);
  });
  it("buildZip refuses unsafe names", () => {
    expect(() => buildZip(new Map([["../x.json", b("{}")]]))).toThrow();
  });
});
