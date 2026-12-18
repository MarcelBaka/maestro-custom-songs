/**
 * Writes a UE 4.27 pak (version 11) with uncompressed, unencrypted entries, an encoded entry table,
 * a path-hash index and a full directory index — the same layout the game's own paks use
 * (verified with reader.ts and hashes.ts against pakchunk0–5).
 */
import { createHash } from "node:crypto";
import { strCrc32, pakPathHash } from "./hashes";
import { Writer } from "./package";
import { PAK_MAGIC } from "./reader";

export const PAK_VERSION = 11;
export const DEFAULT_MOUNT_POINT = "../../../";

export interface PakInputFile {
  /** Path relative to the mount point, forward slashes, e.g. "Maestro/Content/Mods/x.uasset". */
  path: string;
  data: Uint8Array;
}

const sha1 = (b: Uint8Array) => createHash("sha1").update(b).digest();

function encodeEntry(w: Writer, offset: number, size: number) {
  const offset32 = offset <= 0xffffffff;
  const size32 = size <= 0xffffffff;
  // bits: 31 offset32, 30 uncompressed-size32, 29 size32 (compressed only), 23–28 method, 22 encrypted, 6–21 blocks, 0–5 block size
  const value = ((offset32 ? 1 << 31 : 0) | (size32 ? 1 << 30 : 0)) >>> 0;
  w.u32(value);
  if (offset32) w.u32(offset); else w.i64(offset);
  if (size32) w.u32(size); else w.i64(size);
}

function writeEntryHeader(w: Writer, size: number, hash: Buffer) {
  w.i64(0); // offset (0 in the inline copy)
  w.i64(size);
  w.i64(size);
  w.u32(0); // compression method: none
  w.bytes(hash);
  w.u8(0); // flags
  w.u32(0); // compression block size
}

export function buildPak(files: PakInputFile[], opts: { mountPoint?: string; pakFileName?: string } = {}): Buffer {
  const mountPoint = opts.mountPoint ?? DEFAULT_MOUNT_POINT;
  const seen = new Set<string>();
  for (const f of files) {
    if (!/^[A-Za-z0-9_\-./ ]+$/.test(f.path) || f.path.startsWith("/") || f.path.split("/").some((s) => s === ".." || s === "." || s === "")) {
      throw new Error(`unsafe pak path: ${f.path}`);
    }
    const k = f.path.toLowerCase();
    if (seen.has(k)) throw new Error(`duplicate pak path (case-insensitive): ${f.path}`);
    seen.add(k);
  }
  const sorted = [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const out = new Writer();
  const located: Array<{ path: string; offset: number; size: number }> = [];
  for (const f of sorted) {
    const offset = out.length;
    writeEntryHeader(out, f.data.length, sha1(f.data));
    out.bytes(f.data);
    located.push({ path: f.path, offset, size: f.data.length });
  }

  // encoded entries
  const encoded = new Writer();
  const locations = new Map<string, number>();
  for (const l of located) {
    locations.set(l.path, encoded.length);
    encodeEntry(encoded, l.offset, l.size);
  }
  const encodedBytes = encoded.toBuffer();

  const seed = BigInt(strCrc32((opts.pakFileName ?? "pak.pak").toLowerCase()));

  // path hash index (+ empty pruned directory index)
  const phi = new Writer();
  phi.i32(located.length);
  for (const l of located) {
    phi.u64(pakPathHash(l.path, seed, PAK_VERSION));
    phi.i32(locations.get(l.path)!);
  }
  phi.i32(0);
  const phiBytes = phi.toBuffer();

  // full directory index, every parent directory present
  const dirs = new Map<string, Array<{ name: string; loc: number }>>();
  dirs.set("/", []);
  for (const l of located) {
    const slash = l.path.lastIndexOf("/");
    const dir = slash < 0 ? "/" : l.path.slice(0, slash + 1);
    const name = l.path.slice(slash + 1);
    const parts = dir === "/" ? [] : dir.slice(0, -1).split("/");
    for (let i = 1; i <= parts.length; i++) {
      const d = parts.slice(0, i).join("/") + "/";
      if (!dirs.has(d)) dirs.set(d, []);
    }
    dirs.get(dir)!.push({ name, loc: locations.get(l.path)! });
  }
  const fdi = new Writer();
  fdi.i32(dirs.size);
  for (const [d, entries] of [...dirs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    fdi.fstring(d);
    fdi.i32(entries.length);
    for (const e of entries) {
      fdi.fstring(e.name);
      fdi.i32(e.loc);
    }
  }
  const fdiBytes = fdi.toBuffer();

  // primary index, then PHI and FDI blobs, then footer
  const indexOffset = out.length;
  const primaryProbe = (phiOffset: number, fdiOffset: number) => {
    const p = new Writer();
    p.fstring(mountPoint);
    p.i32(located.length);
    p.u64(seed);
    p.u32(1); p.i64(phiOffset); p.i64(phiBytes.length); p.bytes(sha1(phiBytes));
    p.u32(1); p.i64(fdiOffset); p.i64(fdiBytes.length); p.bytes(sha1(fdiBytes));
    p.i32(encodedBytes.length);
    p.bytes(encodedBytes);
    p.i32(0); // non-encoded entries
    return p.toBuffer();
  };
  const primarySize = primaryProbe(0, 0).length;
  const phiOffset = indexOffset + primarySize;
  const fdiOffset = phiOffset + phiBytes.length;
  const primary = primaryProbe(phiOffset, fdiOffset);
  out.bytes(primary);
  out.bytes(phiBytes);
  out.bytes(fdiBytes);

  out.bytes(Buffer.alloc(16)); // encryption key guid
  out.u8(0); // index not encrypted
  out.u32(PAK_MAGIC);
  out.i32(PAK_VERSION);
  out.i64(indexOffset);
  out.i64(primary.length);
  out.bytes(sha1(primary));
  out.bytes(Buffer.alloc(5 * 32)); // no compression methods
  return out.toBuffer();
}
