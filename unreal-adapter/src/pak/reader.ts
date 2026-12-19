/**
 * Read-only reader for Unreal Engine 4 .pak containers (versions 8–11, UE 4.22–4.27).
 * Written from the engine's public serialization layout (FPakInfo, FPakEntry, path-hash /
 * full-directory index). It never writes to the archive and refuses encrypted data instead of
 * trying to decrypt it.
 */
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { inflateSync } from "node:zlib";

export const PAK_MAGIC = 0x5a6f12e1;
/** Marker for an empty FString serialized with a terminator (length 1) rather than length 0. */
export const EMPTY_WITH_NUL = "\u0000";
const FOOTER_SIZE_V8 = 16 + 1 + 4 + 4 + 8 + 8 + 20 + 5 * 32; // 221 bytes (4.22+: 5 compression names)

export interface PakFooter {
  version: number;
  encryptionKeyGuid: string;
  encryptedIndex: boolean;
  indexOffset: bigint;
  indexSize: bigint;
  indexSha1: string;
  compressionMethods: string[];
}

export interface PakEntry {
  path: string;
  offset: bigint;
  size: bigint;
  uncompressedSize: bigint;
  compressionMethod: string; // "None" or a name from the footer
  compressionBlockSize: number;
  blocks: Array<{ start: bigint; end: bigint }>; // relative to offset
  encrypted: boolean;
}

export interface PakIndex {
  file: string;
  fileSize: number;
  footer: PakFooter;
  mountPoint: string;
  entries: PakEntry[];
  pathHashSeed: bigint;
  hasPathHashIndex: boolean;
  hasFullDirectoryIndex: boolean;
}

export class PakError extends Error {
  constructor(public readonly reason: "NOT_PAK" | "UNSUPPORTED_VERSION" | "ENCRYPTED_INDEX" | "NO_DIRECTORY_INDEX" | "ENCRYPTED_ENTRY" | "UNSUPPORTED_COMPRESSION" | "CORRUPT", message: string) {
    super(message);
    this.name = "PakError";
  }
}

/** Little-endian cursor over a buffer. */
export class Cursor {
  pos = 0;
  constructor(readonly buf: Buffer) {}
  u8() { return this.buf.readUInt8(this.pos++); }
  u16() { const v = this.buf.readUInt16LE(this.pos); this.pos += 2; return v; }
  u32() { const v = this.buf.readUInt32LE(this.pos); this.pos += 4; return v; }
  i32() { const v = this.buf.readInt32LE(this.pos); this.pos += 4; return v; }
  u64() { const v = this.buf.readBigUInt64LE(this.pos); this.pos += 8; return v; }
  i64() { const v = this.buf.readBigInt64LE(this.pos); this.pos += 8; return v; }
  bytes(n: number) { const b = this.buf.subarray(this.pos, this.pos + n); if (b.length !== n) throw new PakError("CORRUPT", "unexpected end of data"); this.pos += n; return b; }
  bool32() { return this.u32() !== 0; }
  /**
   * FString: int32 length incl. terminator; negative = UTF-16. An empty string stored with its
   * terminator (length 1) is returned as EMPTY_WITH_NUL so a writer can reproduce it exactly.
   */
  fstring(): string {
    const len = this.i32();
    if (len === 0) return "";
    if (len === 1) { this.bytes(1); return EMPTY_WITH_NUL; }
    if (len > 0) {
      if (len > 1 << 20) throw new PakError("CORRUPT", `string too long (${len})`);
      return this.bytes(len).toString("latin1").replace(/\0$/, "");
    }
    const n = -len;
    if (n > 1 << 20) throw new PakError("CORRUPT", `string too long (${n})`);
    return this.bytes(n * 2).toString("utf16le").replace(/\0$/, "");
  }
}

function readAt(fd: number, position: bigint | number, length: number): Buffer {
  const b = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = readSync(fd, b, done, length - done, Number(position) + done);
    if (n === 0) throw new PakError("CORRUPT", "unexpected end of file");
    done += n;
  }
  return b;
}

export function readFooter(fd: number, fileSize: number): PakFooter {
  if (fileSize < FOOTER_SIZE_V8) throw new PakError("NOT_PAK", "file too small for a pak footer");
  const c = new Cursor(readAt(fd, fileSize - FOOTER_SIZE_V8, FOOTER_SIZE_V8));
  const guid = c.bytes(16).toString("hex");
  const encryptedIndex = c.u8() !== 0;
  const magic = c.u32();
  if (magic !== PAK_MAGIC) throw new PakError("NOT_PAK", "pak magic not found (not a UE 4.22+ pak, or a different footer layout)");
  const version = c.i32();
  if (version < 8 || version > 11) throw new PakError("UNSUPPORTED_VERSION", `pak version ${version} is not supported (8–11)`);
  const indexOffset = c.i64();
  const indexSize = c.i64();
  const indexSha1 = c.bytes(20).toString("hex");
  const compressionMethods: string[] = [];
  for (let i = 0; i < 5; i++) {
    const name = c.bytes(32).toString("latin1").replace(/\0.*$/s, "");
    if (name) compressionMethods.push(name);
  }
  return { version, encryptionKeyGuid: guid, encryptedIndex, indexOffset, indexSize, indexSha1, compressionMethods };
}

function methodName(footer: PakFooter, index: number): string {
  if (index === 0) return "None";
  return footer.compressionMethods[index - 1] ?? `Unknown(${index})`;
}

/** FPakEntry as serialized in the non-encoded list (version >= 8). */
function readPakEntry(c: Cursor, footer: PakFooter, path: string): PakEntry {
  const offset = c.i64();
  const size = c.i64();
  const uncompressedSize = c.i64();
  const methodIndex = footer.version === 8 ? c.u8() : c.u32();
  c.bytes(20); // SHA1
  const blocks: PakEntry["blocks"] = [];
  if (methodIndex !== 0) {
    const n = c.u32();
    for (let i = 0; i < n; i++) blocks.push({ start: c.i64(), end: c.i64() });
  }
  const flags = c.u8();
  const compressionBlockSize = c.u32();
  return { path, offset, size, uncompressedSize, compressionMethod: methodName(footer, methodIndex), compressionBlockSize, blocks, encrypted: (flags & 1) !== 0 };
}

/** Size of the FPakEntry header that precedes each file's data. */
export function entryHeaderSize(e: PakEntry, version: number): number {
  let s = 8 + 8 + 8 + (version === 8 ? 1 : 4) + 20;
  if (e.compressionMethod !== "None") s += 4 + 16 * e.blocks.length;
  return s + 1 + 4;
}

/** FPakFile::DecodePakEntry (version >= 10). */
function decodeEntry(c: Cursor, footer: PakFooter, path: string): PakEntry {
  const value = c.u32();
  let compressionBlockSize: number;
  if ((value & 0x3f) === 0x3f) compressionBlockSize = c.u32();
  else compressionBlockSize = (value & 0x3f) << 11;
  const methodIndex = (value >>> 23) & 0x3f;
  const offset = value & (1 << 31) ? BigInt(c.u32()) : c.i64();
  const uncompressedSize = value & (1 << 30) ? BigInt(c.u32()) : c.i64();
  let size = uncompressedSize;
  if (methodIndex !== 0) size = value & (1 << 29) ? BigInt(c.u32()) : c.i64();
  const encrypted = (value & (1 << 22)) !== 0;
  const blockCount = (value >>> 6) & 0xffff;
  const entry: PakEntry = { path, offset, size, uncompressedSize, compressionMethod: methodName(footer, methodIndex), compressionBlockSize, blocks: [], encrypted };
  if (blockCount > 0) {
    // block placeholders so the header size is right, then real offsets
    entry.blocks = Array.from({ length: blockCount }, () => ({ start: 0n, end: 0n }));
    let start = BigInt(entryHeaderSize(entry, footer.version));
    if (blockCount === 1 && !encrypted) {
      entry.blocks[0] = { start, end: start + size };
    } else {
      for (let i = 0; i < blockCount; i++) {
        const csize = BigInt(c.u32());
        const aligned = encrypted ? ((csize + 15n) / 16n) * 16n : csize;
        entry.blocks[i] = { start, end: start + csize };
        start += aligned;
      }
    }
  }
  return entry;
}

export function readPakIndex(file: string): PakIndex {
  const fileSize = statSync(file).size;
  const fd = openSync(file, "r");
  try {
    const footer = readFooter(fd, fileSize);
    if (footer.encryptedIndex) throw new PakError("ENCRYPTED_INDEX", "the pak index is encrypted; it cannot be read without the game's key (not attempted)");
    if (footer.indexOffset < 0n || footer.indexOffset + footer.indexSize > BigInt(fileSize)) throw new PakError("CORRUPT", "index outside file");
    const c = new Cursor(readAt(fd, footer.indexOffset, Number(footer.indexSize)));
    const mountPoint = c.fstring();
    const numEntries = c.i32();
    const entries: PakEntry[] = [];

    if (footer.version < 10) {
      for (let i = 0; i < numEntries; i++) {
        const path = c.fstring();
        entries.push(readPakEntry(c, footer, path));
      }
      return { file, fileSize, footer, mountPoint, entries, pathHashSeed: 0n, hasPathHashIndex: false, hasFullDirectoryIndex: false };
    }

    const pathHashSeed = c.u64();
    const hasPathHashIndex = c.bool32();
    if (hasPathHashIndex) { c.i64(); c.i64(); c.bytes(20); }
    const hasFullDirectoryIndex = c.bool32();
    let fdiOffset = 0n;
    let fdiSize = 0n;
    if (hasFullDirectoryIndex) { fdiOffset = c.i64(); fdiSize = c.i64(); c.bytes(20); }
    const encodedSize = c.i32();
    const encoded = new Cursor(Buffer.from(c.bytes(encodedSize)));
    const numFiles = c.i32();
    const plain: PakEntry[] = [];
    for (let i = 0; i < numFiles; i++) plain.push(readPakEntry(c, footer, ""));
    if (!hasFullDirectoryIndex) {
      throw new PakError("NO_DIRECTORY_INDEX", `pak has ${numEntries} entries but no full directory index (names would need the path-hash index only)`);
    }
    const d = new Cursor(readAt(fd, fdiOffset, Number(fdiSize)));
    const dirCount = d.i32();
    for (let i = 0; i < dirCount; i++) {
      const dir = d.fstring();
      const fileCount = d.i32();
      for (let j = 0; j < fileCount; j++) {
        const name = d.fstring();
        const location = d.i32();
        const path = (dir === "/" ? "" : dir.replace(/^\//, "")) + name;
        if (location >= 0) {
          encoded.pos = location;
          entries.push(decodeEntry(encoded, footer, path));
        } else if (location !== -0x7fffffff - 1) {
          const e = plain[-location - 1];
          if (!e) throw new PakError("CORRUPT", `bad entry location ${location}`);
          entries.push({ ...e, path });
        }
      }
    }
    return { file, fileSize, footer, mountPoint, entries, pathHashSeed, hasPathHashIndex, hasFullDirectoryIndex };
  } finally {
    closeSync(fd);
  }
}

/** Extracts one file into memory. Encrypted data and non-Zlib compression are refused. */
export function readPakFile(index: PakIndex, entry: PakEntry): Buffer {
  if (entry.encrypted) throw new PakError("ENCRYPTED_ENTRY", `${entry.path} is encrypted (not attempted)`);
  const fd = openSync(index.file, "r");
  try {
    if (entry.compressionMethod === "None") {
      return readAt(fd, entry.offset + BigInt(entryHeaderSize(entry, index.footer.version)), Number(entry.size));
    }
    if (entry.compressionMethod.toLowerCase() !== "zlib") {
      throw new PakError("UNSUPPORTED_COMPRESSION", `${entry.path} uses ${entry.compressionMethod}; only Zlib can be decompressed here`);
    }
    const parts = entry.blocks.map((b) => inflateSync(readAt(fd, entry.offset + b.start, Number(b.end - b.start))));
    const out = Buffer.concat(parts);
    if (BigInt(out.length) !== entry.uncompressedSize) throw new PakError("CORRUPT", `${entry.path}: size mismatch after inflate`);
    return out;
  } finally {
    closeSync(fd);
  }
}
