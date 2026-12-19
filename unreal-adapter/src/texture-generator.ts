/**
 * Cover art as a cooked UE 4.27 Texture2D: uncompressed PF_B8G8R8A8, one inline mip, NeverStream —
 * the same layout as the game's own composer-card textures (confirmed on build 27226664).
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GameAssets } from "./game-assets";
import { serializePackage, type PackageModel, type SerializedPackage } from "./pak/package";
import type { Property } from "./pak/properties";

export class TextureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TextureError";
  }
}

/** Parsed native tail of a cooked single-mip BGRA Texture2D. */
export interface TextureTail {
  head: Buffer; // object-guid bool, strip flags, bCooked, pixel-format FName (20 bytes)
  pixelFormat: string;
  packed: number;
  bulkFlags: number;
  width: number;
  height: number;
  depth: number;
  data: Buffer;
  pixelFormatFName: Buffer; // 8 bytes, reused for the terminator check
}

export function parseTextureTail(tail: Buffer): TextureTail {
  let p = 0;
  const head = tail.subarray(0, 20);
  if (tail.readUInt32LE(0) !== 0 || tail.readUInt32LE(8) !== 1) throw new TextureError("texture is not cooked or has an object guid");
  const pixelFormatFName = tail.subarray(12, 20);
  p = 20 + 8; // skip offset
  const width = tail.readInt32LE(p); p += 4;
  const height = tail.readInt32LE(p); p += 4;
  const packed = tail.readUInt32LE(p); p += 4;
  const len = tail.readInt32LE(p); p += 4;
  if (len <= 0 || len > 64) throw new TextureError("unexpected pixel format string");
  const pixelFormat = tail.toString("latin1", p, p + len - 1); p += len;
  const firstMip = tail.readInt32LE(p); p += 4;
  const numMips = tail.readInt32LE(p); p += 4;
  if (firstMip !== 0 || numMips !== 1) throw new TextureError(`expected one mip, found ${numMips}`);
  if (tail.readUInt32LE(p) !== 1) throw new TextureError("mip is not cooked"); p += 4;
  const bulkFlags = tail.readUInt32LE(p); p += 4;
  if ((bulkFlags & 0x40) === 0 || (bulkFlags & 0x2000) !== 0) throw new TextureError("mip data is not a 32-bit inline payload");
  const count = tail.readUInt32LE(p); p += 4;
  p += 4 + 8; // size on disk, offset in file
  const data = Buffer.from(tail.subarray(p, p + count)); p += count;
  const mw = tail.readInt32LE(p), mh = tail.readInt32LE(p + 4), depth = tail.readInt32LE(p + 8); p += 12;
  if (mw !== width || mh !== height) throw new TextureError("mip size differs from platform data size");
  if (tail.readUInt32LE(p) !== 0) throw new TextureError("virtual textures are not supported"); p += 4;
  if (tail.readInt32LE(p) === 0 && p + 8 === tail.length) {
    // terminator FName "None" — its index is not known here; it must be a name followed by number 0
  }
  if (p + 8 !== tail.length) throw new TextureError("unexpected data after the platform data");
  return { head: Buffer.from(head), pixelFormat, packed, bulkFlags, width, height, depth, data, pixelFormatFName: Buffer.from(pixelFormatFName) };
}

/** Rebuilds the tail; offsets are written by patchTextureExport once the layout is known. */
export function buildTextureTail(t: TextureTail, terminator: Buffer): { tail: Buffer; payloadOffset: number } {
  if (t.pixelFormat !== "PF_B8G8R8A8") throw new TextureError(`only PF_B8G8R8A8 templates are supported, got ${t.pixelFormat}`);
  if (t.data.length !== t.width * t.height * 4) throw new TextureError("pixel data size does not match width × height × 4");
  const pf = Buffer.from(t.pixelFormat + "\0", "latin1");
  const parts: Buffer[] = [];
  const u32 = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
  const i32 = (v: number) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
  parts.push(t.head, Buffer.alloc(8), i32(t.width), i32(t.height), u32(t.packed), i32(pf.length), pf, i32(0), i32(1), u32(1), u32(t.bulkFlags), u32(t.data.length), u32(t.data.length), Buffer.alloc(8));
  const payloadOffset = parts.reduce((a, b) => a + b.length, 0);
  parts.push(t.data, i32(t.width), i32(t.height), i32(t.depth), u32(0), terminator);
  return { tail: Buffer.concat(parts), payloadOffset };
}

function setImportedSize(props: Property[], w: number, h: number) {
  const p = props.find((x) => x.name === "ImportedSize");
  if (p && p.value.kind === "raw" && p.value.bytes.length === 8) {
    const b = Buffer.alloc(8);
    b.writeInt32LE(w, 0);
    b.writeInt32LE(h, 4);
    p.value = { ...p.value, bytes: b };
  }
}

/**
 * Serializes a texture package whose single export carries `tail`; fixes SkipOffset (absolute end of
 * the platform data) and the mip's BulkDataOffsetInFile.
 */
export function serializeTexture(model: PackageModel, payloadOffset: number): SerializedPackage {
  return serializePackage(model, (i, data, abs) => {
    if (i !== 0) return data;
    const d = model.exports[0]!.data;
    if (!("tail" in d)) return data;
    const tailStart = data.length - d.tail.length;
    const out = Buffer.from(data);
    out.writeBigInt64LE(BigInt(abs + data.length - 8), tailStart + 20); // SkipOffset
    out.writeBigInt64LE(BigInt(abs + tailStart + payloadOffset), tailStart + payloadOffset - 8); // mip offset
    return out;
  });
}

/** Loads a template texture and returns a model with new pixels (width × height × BGRA). */
export function textureFromTemplate(g: GameAssets, templatePkg: string, width: number, height: number, bgra: Buffer): { model: PackageModel; payloadOffset: number } {
  const m = g.loadPackage(templatePkg);
  const d = m.exports[0]!.data;
  if (!("tail" in d)) throw new TextureError("template texture has no native data");
  const parsed = parseTextureTail(d.tail);
  const terminator = d.tail.subarray(d.tail.length - 8);
  const rebuilt = buildTextureTail({ ...parsed, width, height, data: bgra }, terminator);
  d.tail = rebuilt.tail;
  setImportedSize(d.properties, width, height);
  return { model: m, payloadOffset: rebuilt.payloadOffset };
}

/** Converts any image ffmpeg can read into width × height BGRA, letterboxed on black. */
export function imageToBgra(image: Uint8Array, size: number, ffmpeg = "ffmpeg"): Buffer {
  const dir = mkdtempSync(join(tmpdir(), "mcs-cover-"));
  try {
    const src = join(dir, "cover.img");
    const out = join(dir, "cover.raw");
    writeFileSync(src, image);
    execFileSync(ffmpeg, [
      "-y", "-loglevel", "error", "-i", src,
      "-vf", `scale=${size}:${size}:force_original_aspect_ratio=decrease,pad=${size}:${size}:(ow-iw)/2:(oh-ih)/2:color=black,format=bgra`,
      "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "bgra", out,
    ], { stdio: ["ignore", "ignore", "pipe"] });
    const raw = readFileSync(out);
    if (raw.length !== size * size * 4) throw new TextureError(`ffmpeg produced ${raw.length} bytes, expected ${size * size * 4}`);
    return raw;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Original procedural cover (no external art): diagonal gradient + concentric rings, colours from the id. */
export function proceduralCover(seed: string, size: number): Buffer {
  const h = createHash("sha256").update(seed).digest();
  const c1 = [h[0]!, h[1]!, h[2]!], c2 = [h[3]!, h[4]!, h[5]!];
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const t = (x + y) / (2 * size);
    const dx = x - size / 2, dy = y - size / 2;
    const ring = Math.floor(Math.sqrt(dx * dx + dy * dy) / (size / 12)) % 2 === 0 ? 1 : 0.8;
    const i = (y * size + x) * 4;
    out[i] = Math.round((c1[2]! * (1 - t) + c2[2]! * t) * ring); // B
    out[i + 1] = Math.round((c1[1]! * (1 - t) + c2[1]! * t) * ring); // G
    out[i + 2] = Math.round((c1[0]! * (1 - t) + c2[0]! * t) * ring); // R
    out[i + 3] = 255;
  }
  return out;
}
