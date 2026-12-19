import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exportPackage } from "../../src/core/exporter";
import { sha256Hex } from "../../src/core/hash";
import { newProject } from "../../src/core/project";
import { makeSineWav } from "../../src/core/wav";
import { tempDir } from "../../tests/helpers";
import { convertForGame, ffmpegAvailable } from "../src/audio-converter";
import { GameAssets } from "../src/game-assets";
import { resolveLayout } from "../src/game-detector";
import { getProfile } from "../src/gesture-mapper";
import { buildCustomSongsPak } from "../src/pak-builder";
import { readPakFile, readPakIndex } from "../src/pak/reader";
import { parsePackage } from "../src/pak/package";
import { buildPak } from "../src/pak/writer";
import { buildTextureTail, imageToBgra, parseTextureTail, proceduralCover } from "../src/texture-generator";
import { validatePak } from "../src/validator";

const hasFfmpeg = ffmpegAvailable();

describe("audio input formats", () => {
  for (const f of ["synthetic.ogg", "synthetic.mp3", "synthetic.wav"]) {
    it.skipIf(!hasFfmpeg)(`converts ${f} to 48 kHz stereo Vorbis with the chart's lead-in`, () => {
      const out = join(tempDir("mcs-fmt-"), "out.ogg");
      const info = convertForGame(join(__dirname, "../../fixtures/audio", f), out, 2, 1);
      expect(info.channels).toBe(2);
      expect(info.sampleRate).toBe(48000);
      expect(info.durationSec).toBeGreaterThan(2 + 2 + 1 - 0.1); // 2 s lead-in + ~2 s audio + 1 s tail
      expect(info.durationSec).toBeLessThan(2 + 2 + 1 + 0.2);
    });
  }
});

describe("cover textures", () => {
  it("rebuilds a BGRA texture tail that parses back to the same pixels", () => {
    const px = proceduralCover("song", 8);
    const tail = buildTextureTail({ head: Buffer.from("00000000010001000100000005000000" + "00000000", "hex"), pixelFormat: "PF_B8G8R8A8", packed: 1, bulkFlags: 0x48, width: 8, height: 8, depth: 1, data: px, pixelFormatFName: Buffer.alloc(8) }, Buffer.alloc(8));
    const t = parseTextureTail(tail.tail);
    expect([t.width, t.height, t.pixelFormat]).toEqual([8, 8, "PF_B8G8R8A8"]);
    expect(t.data.equals(px)).toBe(true);
    expect(tail.payloadOffset).toBe(tail.tail.indexOf(px));
  });
  it("procedural covers are original, opaque and deterministic", () => {
    const a = proceduralCover("mcs_test_001", 16);
    expect(a.length).toBe(16 * 16 * 4);
    expect(a.equals(proceduralCover("mcs_test_001", 16))).toBe(true);
    expect(a.equals(proceduralCover("other", 16))).toBe(false);
    for (let i = 3; i < a.length; i += 4) expect(a[i]).toBe(255);
  });
  it.skipIf(!hasFfmpeg)("turns a PNG into letterboxed BGRA", () => {
    const d = tempDir("mcs-png-");
    const png = join(d, "c.png");
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=64x32", "-frames:v", "1", png]);
    const px = imageToBgra(readFileSync(png), 64);
    expect(px.length).toBe(64 * 64 * 4);
    const at = (x: number, y: number) => [...px.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)];
    const [b, g, r] = at(32, 32);
    expect(r).toBeGreaterThan(240); // red in BGRA (colour conversion may round)
    expect(Math.max(b!, g!)).toBeLessThan(16);
    expect(at(32, 2).slice(0, 3).every((v) => v < 8)).toBe(true); // letterbox
  });
});

function zipSong(dir: string, id: string, opts: { cover?: Buffer; format?: "wav" | "ogg" | "mp3" } = {}) {
  const wav = makeSineWav({ durationMs: 4000, sampleRate: 22050, clickBpm: 120 });
  const format = opts.format ?? "wav";
  let audio: Uint8Array = wav;
  if (format !== "wav") {
    const src = join(dir, `${id}-src.wav`), enc = join(dir, `${id}-enc.${format}`);
    writeFileSync(src, wav);
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", src, ...(format === "ogg" ? ["-c:a", "libvorbis"] : ["-c:a", "libmp3lame"]), enc]);
    audio = new Uint8Array(readFileSync(enc));
  }
  const p = newProject();
  p.meta = { id, title: `Song ${id}`, artist: "Gen", mapper: "M", version: "1.0.0" };
  p.audio = { path: `audio.${format}`, durationMs: 4000, sha256: sha256Hex(audio) };
  p.difficulties = [{ id: "easy", name: "Easy", level: 1, notes: [{ t: 1000, lane: 0, type: "tap" }, { t: 2000, lane: 3, type: "tap" }] }];
  let zip = exportPackage(p, audio, { includeAudio: true }).zip;
  if (opts.cover) {
    // add a cover the way a package author would: song.json "cover" + the image file
    const { unzipSync, zipSync } = require("fflate") as typeof import("fflate");
    const files = unzipSync(zip);
    const manifest = JSON.parse(new TextDecoder().decode(files["song.json"]));
    manifest.cover = "cover.png";
    files["song.json"] = new TextEncoder().encode(JSON.stringify(manifest));
    files["cover.png"] = new Uint8Array(opts.cover);
    zip = zipSync(files);
  }
  const f = join(dir, `${id}.zip`);
  writeFileSync(f, zip);
  return f;
}

describe("id conflicts", () => {
  it("refuses two songs whose ids map to the same asset name before generating anything", () => {
    const d = tempDir("mcs-ids-");
    const pakDir = join(d, "Paks");
    mkdirSync(pakDir, { recursive: true });
    writeFileSync(join(pakDir, "pakchunk0-WindowsNoEditor.pak"), buildPak([{ path: "Maestro/Content/x.uasset", data: Buffer.from("x") }], { pakFileName: "pakchunk0-WindowsNoEditor.pak" }));
    const a = zipSong(d, "song.one");
    const b = zipSong(d, "song-one");
    expect(() => buildCustomSongsPak({ pakDir, songSources: [a, b], profile: getProfile("maestro-27226664-v2"), outDir: join(d, "out") })).toThrow(/map to the same asset name/);
    expect(() => buildCustomSongsPak({ pakDir, songSources: [a, a], profile: getProfile("maestro-27226664-v2"), outDir: join(d, "out") })).toThrow(/given twice/);
  });
});

const install = process.env.MAESTRO_INSTALL_DIR;
describe.skipIf(!install || !existsSync(install ?? "") || !hasFfmpeg)("generator options against the local game", () => {
  const profile = getProfile("maestro-27226664-v2");
  for (const orchestra of ["copy", "idle"] as const) {
    it(`orchestra mode "${orchestra}" generates an own OrchestraScoreAsset that validates`, () => {
      const d = tempDir("mcs-orc-");
      const pakDir = resolveLayout(install!).pakDir;
      const r = buildCustomSongsPak({ pakDir, songSources: [zipSong(d, `orc_${orchestra}`)], profile, outDir: d, orchestra });
      const v = validatePak(r.pakPath, new GameAssets(pakDir), profile, r.catalog.added);
      expect(v.errors).toEqual([]);
      const idx = readPakIndex(r.pakPath);
      const e = idx.entries.find((x) => /OrchestraScore_MCS_orc_.*\.uasset$/.test(x.path))!;
      const m = parsePackage(readPakFile(idx, e), readPakFile(idx, idx.entries.find((x) => x.path === e.path.replace(".uasset", ".uexp"))!));
      const map = (m.exports[0]!.data as { properties: Array<{ value: { kind: string; entries?: unknown[] } }> }).properties[0]!.value;
      expect(map.kind).toBe("map");
      expect(map.entries!.length).toBe(orchestra === "idle" ? 0 : 14);
    });
  }
  for (const format of ["ogg", "mp3"] as const) {
    // regression (PR #2 review): for .ogg the staged source and the converted output used the same path,
    // which ffmpeg refuses, so every OGG song failed the whole build
    it(`builds a song whose package audio is ${format.toUpperCase()}`, () => {
      const d = tempDir(`mcs-${format}-`);
      const pakDir = resolveLayout(install!).pakDir;
      const r = buildCustomSongsPak({ pakDir, songSources: [zipSong(d, `fmt_${format}`, { format })], profile, outDir: join(d, "out") });
      expect(r.songs.map((x) => x.id)).toEqual([`fmt_${format}`]);
      expect(validatePak(r.pakPath, new GameAssets(pakDir), profile, r.catalog.added).errors).toEqual([]);
    });
  }
  it("uses the package's own cover image", () => {
    const d = tempDir("mcs-cov-");
    const png = join(d, "c.png");
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=blue:s=100x100", "-frames:v", "1", png]);
    const pakDir = resolveLayout(install!).pakDir;
    const r = buildCustomSongsPak({ pakDir, songSources: [zipSong(d, "cover_song", { cover: readFileSync(png) })], profile, outDir: d });
    expect(r.songs[0]!.cover).toBe("package");
    expect(validatePak(r.pakPath, new GameAssets(pakDir), profile, r.catalog.added).errors).toEqual([]);
  });
});
