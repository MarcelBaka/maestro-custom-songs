/** Hash functions used by UE 4.27 package name maps and pak path-hash indexes. */

const CRC_TABLE_DEPRECATED = (() => {
  // FCrc::CRCTable_DEPRECATED: big-endian CRC-32 (poly 0x04C11DB7), used by Strihash_DEPRECATED
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let crc = (i << 24) >>> 0;
    for (let j = 0; j < 8; j++) crc = crc & 0x80000000 ? ((crc << 1) ^ 0x04c11db7) >>> 0 : (crc << 1) >>> 0;
    t[i] = crc >>> 0;
  }
  return t;
})();

const CRC_TABLE = (() => {
  // FCrc::CRCTablesSB8[0]: reflected CRC-32 (poly 0xEDB88320), used by StrCrc32
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function toUpperAnsi(ch: number): number {
  return ch >= 0x61 && ch <= 0x7a ? ch - 32 : ch;
}

/**
 * FCrc::Strihash_DEPRECATED (ANSI names): upper-cased byte, right shift, non-reflected table.
 * Verified against the name maps of Maestro's cooked packages.
 */
export function strihashDeprecated(s: string): number {
  let hash = 0;
  for (let i = 0; i < s.length; i++) {
    const b = toUpperAnsi(s.charCodeAt(i)) & 0xff;
    hash = (((hash >>> 8) & 0x00ffffff) ^ CRC_TABLE_DEPRECATED[(hash ^ b) & 0xff]!) >>> 0;
  }
  return hash >>> 0;
}

/** FCrc::StrCrc32: each character is fed as 4 little-endian bytes. */
export function strCrc32(s: string): number {
  let crc = 0xffffffff;
  for (let i = 0; i < s.length; i++) {
    let ch = s.charCodeAt(i);
    for (let k = 0; k < 4; k++) {
      crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ ch) & 0xff]!;
      ch >>>= 8;
    }
  }
  return ~crc >>> 0;
}

/** The two uint16 values stored after each name in a package name map. */
export function nameHashes(s: string): [number, number] {
  return [strihashDeprecated(s) & 0xffff, strCrc32(s) & 0xffff];
}

const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x00000100000001b3n;
const MASK64 = (1n << 64n) - 1n;

/** FFnv::MemFnv64 over bytes with a given offset basis. */
export function fnv64(bytes: Uint8Array, offset: bigint): bigint {
  let h = offset & MASK64;
  for (const b of bytes) h = ((h ^ BigInt(b)) * FNV_PRIME) & MASK64;
  return h;
}

/**
 * FPakFile::HashPath for pak version 11 (Fnv64BugFix): lower-cased TCHAR (UTF-16LE) bytes,
 * offset basis = FNV offset + seed.
 */
export function pakPathHash(relativePath: string, seed: bigint, version = 11): bigint {
  const lower = Buffer.from(relativePath.toLowerCase(), "utf16le");
  return version >= 11 ? fnv64(lower, (FNV_OFFSET + seed) & MASK64) : fnv64(lower, seed);
}
