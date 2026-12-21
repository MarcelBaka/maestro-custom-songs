import { existsSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { elementIssues } from "../../src/core/orchestra";
import { CUE_INSTRUMENTS } from "../../src/core/types";
import { validateBeatmap } from "../../src/core/validate";
import { convertChart } from "../src/chart-converter";
import { GameAssets } from "../src/game-assets";
import { listGameSongs, readGameSong } from "../src/game-chart-reader";
import { resolveLayout } from "../src/game-detector";
import { getProfile } from "../src/gesture-mapper";

const install = process.env.MAESTRO_INSTALL_DIR;
describe.skipIf(!install || !existsSync(install ?? ""))("reading Maestro's own songs (read-only)", () => {
  // opened lazily: without the game this block is skipped, but its body still runs while tests are collected
  let g: GameAssets;
  let songs: ReturnType<typeof listGameSongs>;
  const profile = getProfile("maestro-27226664-v2");
  beforeAll(() => {
    g = new GameAssets(resolveLayout(install!).pakDir);
    songs = listGameSongs(g);
  });

  it("lists the songs of the base game and the DLCs with their real titles", () => {
    expect(songs.length).toBeGreaterThan(40);
    expect(songs.some((s) => /5th Symphony/.test(s.title) && /Beethoven/.test(s.composer))).toBe(true);
    expect(songs.some((s) => s.collection !== "Base game")).toBe(true);
    expect(songs.some((s) => /MasterClass/i.test(s.track))).toBe(false);
  });

  it("turns a song into valid beatmaps for all four difficulties, with its audio", () => {
    const s = readGameSong(g, "/Game/Scores/Dvorak_FromTheNewWorld/DA_Track_Dvorak_FromTheNewWorld", profile);
    expect(s.charts.map((c) => c.slot)).toEqual(["Easy", "Medium", "Hard", "Expert"]);
    expect(s.ogg?.subarray(0, 4).toString()).toBe("OggS");
    expect(s.durationMs).toBeGreaterThan(200_000);
    for (const c of s.charts) {
      expect(validateBeatmap(c.beatmap, s.durationMs).issues).toEqual([]);
      expect(c.beatmap.notes.length).toBeGreaterThan(50);
    }
    const expert = s.charts[3]!.beatmap;
    expect(expert.notes.some((n) => n.accent)).toBe(true);
    expect(expert.sides?.length).toBeGreaterThan(3);
    expect(expert.dynamics?.length).toBeGreaterThan(0);
    // our instrument list is exactly what this song's charts cue, so every circle is read
    expect(s.charts.every((c) => c.skipped.cues === 0 && c.beatmap.cues!.length > 0)).toBe(true);
    expect(new Set(s.charts.flatMap((c) => c.beatmap.cues!.map((x) => x.instrument)))).toEqual(new Set(CUE_INSTRUMENTS));
    for (const c of s.charts) expect(elementIssues(c.beatmap).filter((i) => /circle/.test(i.message))).toEqual([]); // no circle during a line
  });

  it("round-trips: converting the read chart back gives the game's own gestures and types", () => {
    for (const s of songs.slice(0, 12)) {
      const song = readGameSong(g, s.track, profile);
      for (const c of song.charts) {
        const ir = convertChart(c.beatmap, song.durationMs, profile);
        const original = c.beatmap.notes.length;
        expect(ir.events.reduce((n, e) => n + e.notes.length, 0)).toBe(original);
        // every Accent beat in the game had 2–3 tokens, and the converter writes them back the same way
        for (const e of ir.events) expect(e.tokenType === profile.tokenTypeAccent ? e.tokens.length >= 2 : e.tokens.length === 1).toBe(true);
      }
    }
  });
});
