import { unzipSync, zipSync, type Zippable } from "fflate";
import { CustomSongsError, type ValidationIssue } from "./errors";

export const ZIP_LIMITS = {
  maxEntries: 64,
  maxNonAudioBytes: 50 * 1024 * 1024,
  maxTotalBytes: 512 * 1024 * 1024,
  maxRatio: 200,
};

export const ALLOWED_EXTENSIONS = [".json", ".ogg", ".mp3", ".wav", ".png", ".jpg"];
const AUDIO_EXT = [".ogg", ".mp3", ".wav"];
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export interface ZipEntryInfo {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  externalAttrs: number;
  madeBy: number;
  flags: number;
}

/** Reads the ZIP central directory without decompressing anything. */
export function readCentralDirectory(buf: Uint8Array): ZipEntryInfo[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new CustomSongsError("E_UNSAFE_PATH", "not a ZIP archive (no end of central directory)");
  const count = dv.getUint16(eocd + 10, true);
  let off = dv.getUint32(eocd + 16, true);
  const entries: ZipEntryInfo[] = [];
  for (let i = 0; i < count; i++) {
    if (off + 46 > buf.length || dv.getUint32(off, true) !== 0x02014b50) {
      throw new CustomSongsError("E_UNSAFE_PATH", "corrupt ZIP central directory");
    }
    const madeBy = dv.getUint16(off + 4, true);
    const flags = dv.getUint16(off + 8, true);
    const compressedSize = dv.getUint32(off + 20, true);
    const uncompressedSize = dv.getUint32(off + 24, true);
    const nameLen = dv.getUint16(off + 28, true);
    const extraLen = dv.getUint16(off + 30, true);
    const commentLen = dv.getUint16(off + 32, true);
    const externalAttrs = dv.getUint32(off + 38, true);
    const nameBytes = buf.subarray(off + 46, off + 46 + nameLen);
    const name = new TextDecoder("utf-8").decode(nameBytes);
    entries.push({ name, compressedSize, uncompressedSize, externalAttrs, madeBy, flags });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function ext(name: string): string {
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : name.slice(i).toLowerCase();
}

/** Returns a reason when a ZIP entry name is unsafe for a flat song package, otherwise undefined. */
export function unsafeEntryReason(name: string): string | undefined {
  if (name.length === 0 || name.length > 128) return "empty or too long name";
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(name)) return "control character";
  if (name.includes("/") || name.includes("\\")) return "nested path or absolute path";
  if (name === "." || name === ".." || name.includes("..")) return "parent directory reference";
  if (name.includes(":")) return "drive letter or alternate data stream";
  if (/[<>"|?*]/.test(name)) return "character invalid on Windows";
  if (/[. ]$/.test(name)) return "trailing dot or space";
  if (name.startsWith(".")) return "hidden file";
  if (RESERVED.test(name)) return "reserved Windows device name";
  if (!ALLOWED_EXTENSIONS.includes(ext(name))) return `extension ${ext(name) || "(none)"} not allowed`;
  return undefined;
}

function isSymlink(e: ZipEntryInfo): boolean {
  const hostOs = e.madeBy >> 8;
  const unixMode = (e.externalAttrs >>> 16) & 0xffff;
  return hostOs === 3 && (unixMode & 0o170000) === 0o120000;
}

/** Checks every entry against §5.1 before anything is decompressed. */
export function inspectZip(buf: Uint8Array): { entries: ZipEntryInfo[]; issues: ValidationIssue[] } {
  const entries = readCentralDirectory(buf);
  const issues: ValidationIssue[] = [];
  const add = (path: string, message: string) => issues.push({ code: "E_UNSAFE_PATH", path, message });
  if (entries.length > ZIP_LIMITS.maxEntries) add("", `too many entries (${entries.length})`);
  const seen = new Set<string>();
  let total = 0;
  for (const e of entries) {
    if (e.name.endsWith("/")) {
      add(e.name, "directories are not allowed (package must be flat)");
      continue;
    }
    const reason = unsafeEntryReason(e.name);
    if (reason) add(e.name, reason);
    if (isSymlink(e)) add(e.name, "symbolic link");
    if (e.flags & 0x1) add(e.name, "encrypted entry");
    const lower = e.name.toLowerCase();
    if (seen.has(lower)) add(e.name, "duplicate name (case-insensitive)");
    seen.add(lower);
    total += e.uncompressedSize;
    if (!AUDIO_EXT.includes(ext(e.name)) && e.uncompressedSize > ZIP_LIMITS.maxNonAudioBytes) add(e.name, "file too large");
    if (e.compressedSize > 0 && e.uncompressedSize / e.compressedSize > ZIP_LIMITS.maxRatio && e.uncompressedSize > 1024 * 1024) {
      add(e.name, "suspicious compression ratio");
    }
  }
  if (total > ZIP_LIMITS.maxTotalBytes) add("", "archive too large when extracted");
  return { entries, issues };
}

/** Inspects, then decompresses. Throws E_UNSAFE_PATH when any rule of §5.1 is violated. */
export function safeUnzip(buf: Uint8Array): Map<string, Uint8Array> {
  const { entries, issues } = inspectZip(buf);
  if (issues.length) throw new CustomSongsError("E_UNSAFE_PATH", `unsafe ZIP: ${issues.map((i) => `${i.path}: ${i.message}`).join("; ")}`, issues);
  const declared = new Map(entries.map((e) => [e.name, e.uncompressedSize]));
  const out = unzipSync(buf);
  const files = new Map<string, Uint8Array>();
  for (const [name, data] of Object.entries(out)) {
    const expected = declared.get(name);
    if (expected === undefined || data.length !== expected) {
      throw new CustomSongsError("E_UNSAFE_PATH", `entry ${name} does not match central directory`);
    }
    files.set(name, data);
  }
  return files;
}

/** Deterministic flat ZIP (fixed mtime, sorted names). Audio is stored, JSON deflated. */
export function buildZip(files: Map<string, Uint8Array>): Uint8Array {
  const z: Zippable = {};
  const mtime = new Date(Date.UTC(2020, 0, 1));
  for (const name of [...files.keys()].sort()) {
    const reason = unsafeEntryReason(name);
    if (reason) throw new CustomSongsError("E_UNSAFE_PATH", `refusing to write ${name}: ${reason}`);
    const level = AUDIO_EXT.includes(ext(name)) || [".png", ".jpg"].includes(ext(name)) ? 0 : 9;
    z[name] = [files.get(name)!, { level, mtime }];
  }
  return zipSync(z);
}
