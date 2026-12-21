import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exportPackage } from "../../src/core/exporter";
import { sha256Hex } from "../../src/core/hash";
import { newProject } from "../../src/core/project";
import type { Note } from "../../src/core/types";
import { makeSineWav } from "../../src/core/wav";
import { tempDir } from "../../tests/helpers";
import { assetNameFor, GeneratorError, MOD_ROOT } from "../src/asset-generator";
import { ffmpegAvailable } from "../src/audio-converter";
import { BASE_CATALOG } from "../src/catalog-probe";
import { GameAssets, toPakPath } from "../src/game-assets";
import { resolveLayout } from "../src/game-detector";
import { getProfile } from "../src/gesture-mapper";
import { assignSlots, buildCustomSongsPak } from "../src/pak-builder";
import { parsePackage, serializePackage } from "../src/pak/package";
import { readPakFile, readPakIndex } from "../src/pak/reader";
import { buildPak } from "../src/pak/writer";
import { validatePak } from "../src/validator";

describe("stage C without the game", () => {
  it("assigns difficulties to the four game slots by level", () => {
    expect(assignSlots([{ id: "a", level: 3 }])).toEqual({ Easy: "a", Medium: "a", Hard: "a", Expert: "a" });
    expect(assignSlots([{ id: "hard", level: 8 }, { id: "easy", level: 2 }])).toEqual({ Easy: "easy", Medium: "easy", Hard: "hard", Expert: "hard" });
    expect(assignSlots([1, 5, 9, 14].map((level, i) => ({ id: `d${i}`, level })))).toEqual({ Easy: "d0", Medium: "d1", Hard: "d2", Expert: "d3" });
  });
  it("makes safe asset names and refuses unusable ids", () => {
    expect(assetNameFor("mcs_test_001")).toBe("MCS_mcs_test_001");
    expect(assetNameFor("my.song-v2")).toBe("MCS_my_song_v2");
    expect(() => assetNameFor("a")).toThrow(GeneratorError);
    // regression: "…_2020" is (name, number) for the game, so the song never showed up in the menu
    expect(assetNameFor("fly-me-to-the-moon-2020")).toBe("MCS_fly_me_to_the_moon_2020_s");
    expect(assetNameFor("take_0")).toBe("MCS_take_0_s");
    expect(assetNameFor("song2020")).toBe("MCS_song2020");
  });
});

const install = process.env.MAESTRO_INSTALL_DIR;
const canBuild = !!install && existsSync(install) && ffmpegAvailable();

/** Synthetic song exported by the app's own exporter. */
function songZip(dir: string, id: string, notes: Note[], durationMs = 6000) {
  const audio = makeSineWav({ durationMs, sampleRate: 22050, clickBpm: 120 });
  const p = newProject();
  p.meta = { id, title: `Test ${id} – Żółć`, artist: "Gen", mapper: "M", version: "1.0.0" };
  p.audio = { path: "audio.wav", durationMs, sha256: sha256Hex(audio) };
  p.timing = { bpm: 120, offsetMs: 0, snap: 4 };
  p.difficulties = [{ id: "easy", name: "Easy", level: 1, notes }];
  const f = join(dir, `${id}.zip`);
  writeFileSync(f, exportPackage(p, audio, { includeAudio: true }).zip);
  return f;
}

describe.skipIf(!canBuild)("stage C against the local game install (MAESTRO_INSTALL_DIR)", () => {
  const profile = getProfile("maestro-27226664-v2");
  const pakDir = () => resolveLayout(install!).pakDir;
  const notes: Note[] = [{ t: 1000, lane: 0, type: "tap" }, { t: 2000, lane: 3, type: "tap" }, { t: 3000, lane: 1, type: "tap" }, { t: 3000, lane: 2, type: "tap" }];

  it("builds two songs into one pak that validates, keeps the official catalog, and is reproducible", () => {
    const dir = tempDir("mcs-stagec-");
    const a = songZip(dir, "song_alpha", notes);
    const b = songZip(dir, "song_beta", notes.slice(0, 2));
    const r1 = buildCustomSongsPak({ pakDir: pakDir(), songSources: [a, b], profile, outDir: join(dir, "o1") });
    const r2 = buildCustomSongsPak({ pakDir: pakDir(), songSources: [a, b], profile, outDir: join(dir, "o2") });
    expect(r1.pakSha256).toBe(r2.pakSha256);
    const g = new GameAssets(pakDir());
    const v = validatePak(r1.pakPath, g, profile, r1.catalog.added);
    expect(v.errors).toEqual([]);
    expect(v.tracks).toEqual([`${MOD_ROOT}/MCS_song_alpha/DA_Track_MCS_song_alpha.DA_Track_MCS_song_alpha`, `${MOD_ROOT}/MCS_song_beta/DA_Track_MCS_song_beta.DA_Track_MCS_song_beta`]);
    expect(r1.catalog.originalEntries).toBeGreaterThan(0);
  });

  it("the validator rejects a pak that touches an official asset outside the overlay", () => {
    const dir = tempDir("mcs-stagec-");
    const r = buildCustomSongsPak({ pakDir: pakDir(), songSources: [songZip(dir, "song_gamma", notes)], profile, outDir: dir });
    const idx = readPakIndex(r.pakPath);
    const files = idx.entries.map((e) => ({ path: e.path, data: readPakFile(idx, e) }));
    files.push({ path: "Maestro/Content/Scores/Dvorak_FromTheNewWorld/Score_Dvorak_FromTheNewWorld_Easy.uasset", data: Buffer.from("x") });
    const bad = join(dir, "bad.pak");
    writeFileSync(bad, buildPak(files, { pakFileName: "bad.pak" }));
    const v = validatePak(bad, new GameAssets(pakDir()), profile, r.catalog.added);
    expect(v.ok).toBe(false);
    expect(v.errors.join("\n")).toMatch(/outside the mod root/);
  });

  it("the sound cue's hard references name our own wave, and the validator rejects a dangling one", () => {
    // regression (VR tests 2026-12-20/21): the import kept the template's object name, so every song was silent
    const dir = tempDir("mcs-stagec-");
    const r = buildCustomSongsPak({ pakDir: pakDir(), songSources: [songZip(dir, "song-2020", notes)], profile, outDir: dir });
    const idx = readPakIndex(r.pakPath);
    const ua = idx.entries.find((e) => /\/Cue_MCS_song_2020_s\.uasset$/.test(e.path))!.path, ux = ua.replace(".uasset", ".uexp");
    const get = (p: string) => readPakFile(idx, idx.entries.find((e) => e.path === p)!);
    const m = parsePackage(get(ua), get(ux));
    const waves = m.imports.filter((i) => i.className === "SoundWave");
    expect(waves.map((i) => i.objectName)).toEqual(["SW_MCS_song_2020_s", "SW_MCS_song_2020_s"]);
    for (const e of m.exports.filter((x) => x.objectName.startsWith("SoundNodeWavePlayer"))) {
      const tail = (e.data as { tail: Buffer }).tail;
      expect(m.imports[-tail.readInt32LE(tail.length - 4) - 1]!.objectName).toBe("SW_MCS_song_2020_s");
    }
    expect(validatePak(r.pakPath, new GameAssets(pakDir()), profile, r.catalog.added).errors).toEqual([]);

    waves[0]!.objectName = "Dvorak_FromTheNewWorld";
    const out = serializePackage(m);
    const files = idx.entries.map((e) => ({ path: e.path, data: e.path === ua ? out.uasset : e.path === ux ? out.uexp : readPakFile(idx, e) }));
    const bad = join(dir, "bad.pak");
    writeFileSync(bad, buildPak(files, { pakFileName: "bad.pak" }));
    expect(validatePak(bad, new GameAssets(pakDir()), profile, r.catalog.added).errors.join("\n")).toMatch(/imports Dvorak_FromTheNewWorld, which is not in/);
  });

  it("the validator catches a catalog overlay that drops an official track", () => {
    const dir = tempDir("mcs-stagec-");
    const r = buildCustomSongsPak({ pakDir: pakDir(), songSources: [songZip(dir, "song_delta", notes)], profile, outDir: dir });
    const idx = readPakIndex(r.pakPath);
    const get = (p: string) => readPakFile(idx, idx.entries.find((e) => e.path === p)!);
    const ua = toPakPath(BASE_CATALOG, ".uasset"), ux = toPakPath(BASE_CATALOG, ".uexp");
    const m = parsePackage(get(ua), get(ux));
    const d = m.exports[0]!.data;
    if ("properties" in d && d.properties[0]!.value.kind === "array") d.properties[0]!.value.items.shift();
    const out = serializePackage(m);
    const files = idx.entries.map((e) => ({ path: e.path, data: e.path === ua ? out.uasset : e.path === ux ? out.uexp : readPakFile(idx, e) }));
    const bad = join(dir, "bad.pak");
    writeFileSync(bad, buildPak(files, { pakFileName: "bad.pak" }));
    const v = validatePak(bad, new GameAssets(pakDir()), profile, r.catalog.added);
    expect(v.errors.join("\n")).toMatch(/changed or reordered official entries/);
  });

  it("refuses a song with hold notes instead of building it without them", () => {
    const dir = tempDir("mcs-stagec-");
    const z = songZip(dir, "song_hold", [{ t: 1000, lane: 0, type: "hold", durationMs: 500 }]);
    expect(() => buildCustomSongsPak({ pakDir: pakDir(), songSources: [z], profile, outDir: dir })).toThrow(/hold is not supported/);
  });
});

it("the stage C integration tests are reported when skipped", () => {
  if (!canBuild) console.warn("stage C integration tests skipped: set MAESTRO_INSTALL_DIR to a Maestro install and install ffmpeg");
  expect(true).toBe(true);
});
