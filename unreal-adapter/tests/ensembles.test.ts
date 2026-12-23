import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { playersOf, PRESETS, type EnsembleId } from "../../src/core/ensemble";
import { exportPackage } from "../../src/core/exporter";
import { sha256Hex } from "../../src/core/hash";
import { newProject } from "../../src/core/project";
import { CUE_INSTRUMENTS, type Note } from "../../src/core/types";
import { makeSineWav } from "../../src/core/wav";
import { tempDir } from "../../tests/helpers";
import { ffmpegAvailable } from "../src/audio-converter";
import { musicianId } from "../src/ensembles";
import { GameAssets, packageOf, toPakPath } from "../src/game-assets";
import { resolveLayout } from "../src/game-detector";
import { getProfile } from "../src/gesture-mapper";
import { buildCustomSongsPak } from "../src/pak-builder";
import { parsePackage } from "../src/pak/package";
import { readPakFile, readPakIndex } from "../src/pak/reader";
import { validatePak } from "../src/validator";

const install = process.env.MAESTRO_INSTALL_DIR;
const canBuild = !!install && existsSync(install) && ffmpegAvailable();
const choices: EnsembleId[] = [...(Object.keys(PRESETS) as EnsembleId[]), "custom:woodwinds+choirCenter"];

describe.skipIf(!canBuild)("performers in the pak, against the local game", () => {
  it("puts each choice on the stage of its own song", () => {
    const dir = tempDir();
    const wav = makeSineWav({ durationMs: 24000, sampleRate: 22050, clickBpm: 120 });
    const sources = choices.map((_, i) => {
      const p = newProject();
      const notes: Note[] = Array.from({ length: 40 }, (_x, k) => ({ t: 500 + k * 500, lane: k % 4, type: "tap" }));
      p.meta = { ...p.meta, id: `who_plays_${"abcdefghijkl"[i]}`, title: `Who plays ${i}`, artist: "Test", mapper: "Test", version: "1.0.0" };
      p.audio = { path: "a.wav", durationMs: 24000, sha256: sha256Hex(wav) };
      p.timing = { bpm: 120, offsetMs: 0, snap: 4 };
      p.difficulties = [{ id: "easy", name: "Easy", level: 3, notes, cues: CUE_INSTRUMENTS.map((instrument, k) => ({ t: 1000 + k * 1000, instrument })) }];
      const zip = join(dir, `${i}.zip`);
      writeFileSync(zip, exportPackage(p, wav, { includeAudio: true }).zip);
      return zip;
    });
    const { pakDir } = resolveLayout(install!), profile = getProfile("maestro-27226664-v2"), game = new GameAssets(pakDir);
    const ensembles = Object.fromEntries(choices.map((e, i) => [`who_plays_${"abcdefghijkl"[i]}`, e]));
    const built = buildCustomSongsPak({ pakDir, songSources: sources, profile, outDir: dir, ensembles });
    expect(validatePak(built.pakPath, game, profile, built.catalog.added).errors).toEqual([]);

    const idx = readPakIndex(built.pakPath);
    const load = (pkg: string) => {
      const f = (ext: string) => idx.entries.find((e) => e.path === toPakPath(pkg, ext));
      return f(".uasset") ? parsePackage(readPakFile(idx, f(".uasset")!), readPakFile(idx, f(".uexp")!)) : game.loadPackage(pkg);
    };
    const prop = (pkg: string, n: string) => {
      const d = load(pkg).exports[0]!.data;
      return "properties" in d ? d.properties.find((x) => x.name === n)?.value : undefined;
    };
    for (const s of built.songs) {
      const e = s.ensemble, track = packageOf(s.track), root = track.slice(0, track.lastIndexOf("/"));
      const want = new Set(playersOf(e).map(musicianId));
      // the song's own list of performers, and the stage setup its track points to
      const score = prop(`${root}/Map_${s.assetName}_Easy`, "OrchestraScore");
      const list = score?.kind === "softObject" ? prop(packageOf(score.assetPath), "MusiciansScoreAssets") : undefined;
      const listed = new Set(list?.kind === "map" ? list.entries.map(([k]) => (k.kind === "name" ? k.value : "")) : []);
      for (const w of want) expect(listed.has(w), `${e}: ${w} performs`).toBe(true);
      const t = load(track), oc = prop(track, "OrchestraConfigAsset");
      const imp = oc?.kind === "object" ? t.imports[-oc.value - 1]! : undefined;
      const seats = prop(t.imports[-imp!.outerIndex - 1]!.objectName, "Seats");
      const seated = new Set(seats?.kind === "array" ? seats.items.map((i) => { const m = i.kind === "struct" ? i.fields.find((f) => f.name === "MusicianId")?.value : undefined; return m?.kind === "name" ? m.value : ""; }) : []);
      seated.delete("None");
      for (const w of want) if (!w.startsWith("Choir")) expect(seated.has(w), `${e}: ${w} has a seat`).toBe(true);
      if (e.startsWith("custom:") || ["choir", "smallChoir", "soloViolin", "soloPiano"].includes(e)) {
        expect(listed, e).toEqual(want);
        expect(seated, e).toEqual(new Set([...want].filter((w) => !w.startsWith("Choir"))));
      }
    }
  }, 120_000);

  it("leaves a pak with the default orchestra as it was", () => {
    const { pakDir } = resolveLayout(install!), profile = getProfile("maestro-27226664-v2"), dir = tempDir(), wav = makeSineWav({ durationMs: 6000, sampleRate: 22050, clickBpm: 120 });
    const p = newProject();
    p.meta = { ...p.meta, id: "default_stage", title: "Default", artist: "Test", mapper: "Test", version: "1.0.0" };
    p.audio = { path: "a.wav", durationMs: 6000, sha256: sha256Hex(wav) };
    p.difficulties = [{ id: "easy", name: "Easy", level: 3, notes: [{ t: 1000, lane: 0, type: "tap" }, { t: 3000, lane: 3, type: "tap" }] }];
    const zip = join(dir, "d.zip");
    writeFileSync(zip, exportPackage(p, wav, { includeAudio: true }).zip);
    const build = (sub: string, ensembles?: Record<string, EnsembleId>) => buildCustomSongsPak({ pakDir, songSources: [zip], profile, outDir: join(dir, sub), ensembles });
    const plain = build("a");
    expect(build("b", { default_stage: "orchestra" }).pakSha256).toBe(plain.pakSha256);
    expect(plain.songs[0]!.externalReferences.some((r) => /DA_Orchestra_Classical_Dvorak/.test(r))).toBe(true);
    expect(build("c", { default_stage: "choir" }).pakSha256).not.toBe(plain.pakSha256);
  }, 60_000);
});
