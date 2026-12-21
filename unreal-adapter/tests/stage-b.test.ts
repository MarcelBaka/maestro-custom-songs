import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exportPackage } from "../../src/core/exporter";
import { sha256Hex } from "../../src/core/hash";
import { newProject } from "../../src/core/project";
import type { Beatmap, Note } from "../../src/core/types";
import { makeSineWav } from "../../src/core/wav";
import { tempDir } from "../../tests/helpers";
import { AudioError, convertForGame, ffmpegAvailable, parseOggVorbis } from "../src/audio-converter";
import { ConversionError, convertChart, MIN_BEAT_GAP_SEC, toScoreData } from "../src/chart-converter";
import { matchProfile, KNOWN_BUILDS } from "../src/game-detector";
import { toGamePath, toPakPath } from "../src/game-assets";
import { getProfile, ProfileError, validateProfile, PROFILES, type GestureProfile } from "../src/gesture-mapper";
import { fnv64, nameHashes, pakPathHash } from "../src/pak/hashes";
import { readSong } from "../src/package-reader";

const P = getProfile("maestro-27226664-hypothesis-v1");
const bm = (notes: Note[], timing: Partial<Beatmap["timing"]> = {}): Beatmap => ({ formatVersion: 1, timing: { bpm: 120, offsetMs: 0, snap: 4, ...timing }, notes });

describe("chart converter", () => {
  it("uses lead-in + t/1000 with the documented example (120 BPM, 4 count-in beats → 2 s; t=500 → 2.5 s)", () => {
    const ir = convertChart(bm([{ t: 500, lane: 0, type: "tap" }]), 10_000, P);
    expect(ir.leadInSec).toBe(2);
    expect(ir.events[0]!.timeSec).toBeCloseTo(2.5, 6);
    expect(ir.beats[ir.events[0]!.beatIndex]).toBeCloseTo(2.5, 6);
    expect(ir.maxQuantizationErrorSec).toBeLessThan(1e-6);
  });

  it("is deterministic and float32-exact, strictly increasing", () => {
    const notes: Note[] = [0, 250, 375, 1000, 4999].map((t, i) => ({ t, lane: i % 4, type: "tap" as const }));
    const a = convertChart(bm(notes, { snap: 8 }), 5000, P);
    const b = convertChart(bm(notes, { snap: 8 }), 5000, P);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    for (let i = 1; i < a.beats.length; i++) expect(a.beats[i]!).toBeGreaterThan(a.beats[i - 1]!);
    for (const t of a.beats) expect(Math.fround(t)).toBe(t);
  });

  it("gives a note on the grid one beat, not a second one a fraction of a millisecond away", () => {
    // 79 BPM: a beat is 759.49… ms, so rounded note times never match the grid exactly
    const beat = 60_000 / 79, at = (k: number) => Math.round(51 + k * beat);
    const notes: Note[] = Array.from({ length: 60 }, (_, k) => ({ t: at(k), lane: k % 4, type: "tap" as const }));
    const map: Beatmap = { ...bm(notes, { bpm: 79, offsetMs: 51 }), sides: [{ t: at(8), side: 40 }], dynamics: [{ t: at(10), endT: at(12) + 1, kind: "sustain" }] };
    const ir = convertChart(map, 60_000, P);
    for (let i = 1; i < ir.beats.length; i++) expect(ir.beats[i]! - ir.beats[i - 1]!).toBeGreaterThanOrEqual(MIN_BEAT_GAP_SEC);
    expect(ir.events.map((e) => e.notes[0]!.t)).toEqual(notes.map((n) => n.t));
    expect(ir.maxQuantizationErrorSec).toBeLessThan(1e-5);
    expect(ir.events[8]!.beatIndex).toBe(ir.sections[1]!.beatIndex);
    expect([ir.dynamics[0]!.beginBeat, ir.dynamics[0]!.endBeat]).toEqual([ir.events[10]!.beatIndex, ir.events[12]!.beatIndex]);
    // beats without a note are still there
    expect(convertChart(bm([notes[0]!, notes[9]!], { bpm: 79, offsetMs: 51 }), 60_000, P).beats).toHaveLength(ir.beats.length);
  });

  it("maps the four lanes to four distinct tokens and merges simultaneous notes into one ScoreBeat", () => {
    const ir = convertChart(bm([0, 1, 2, 3].map((lane) => ({ t: 1000 * (lane + 1), lane, type: "tap" as const })).concat([{ t: 6000, lane: 0, type: "tap" }, { t: 6000, lane: 3, type: "tap" }])), 8000, P);
    expect(ir.events.map((e) => e.tokens)).toEqual([[1], [2], [3], [0], [1, 0]]);
    const s = toScoreData(ir);
    expect(s.numInitialBeatsToSkip).toBe(4);
    expect(s.scoreBeats.every((b) => b.beatIndex >= 4)).toBe(true);
    // one gesture: Normal; several on one beat: Accent, as in every chart of the game
    expect(s.scoreBeats.map((b) => b.tokenType)).toEqual([0, 0, 0, 0, 2]);
  });

  it("converts accents, low gestures and diagonals like the game's own charts", () => {
    const ir = convertChart(
      bm([
        { t: 1000, lane: 0, type: "tap", accent: 2 }, // Down+Down
        { t: 2000, lane: 3, type: "tap", accent: 3 }, // Up+Up+Up
        { t: 3000, lane: 4, type: "tap" }, // DownLeft+DownRight
        { t: 3000, lane: 5, type: "tap" },
        { t: 4000, lane: 1, type: "tap", low: true }, // Low Left
      ]),
      6000,
      P,
    );
    expect(ir.events.map((e) => [e.tokens, e.tokenType])).toEqual([
      [[1, 1], 2],
      [[0, 0, 0], 2],
      [[4, 5], 2],
      [[2], 1],
    ]);
    expect(() => convertChart(bm([{ t: 500, lane: 0, type: "tap", accent: 3 }, { t: 500, lane: 1, type: "tap" }]), 3000, P)).toThrow(/4 gestures at 500 ms/);
    expect(() => convertChart(bm([{ t: 500, lane: 0, type: "tap", low: true }, { t: 500, lane: 1, type: "tap" }]), 3000, P)).toThrow(/Low only alone/);
  });

  it("puts circles (cues) on their beats, one per beat, and refuses one past the end", () => {
    const b: Beatmap = { ...bm([{ t: 1000, lane: 0, type: "tap" }]), cues: [{ t: 1000, instrument: "tutti" }, { t: 1250, instrument: "horn" }, { t: 1251, instrument: "flute" }] };
    const ir = convertChart(b, 4000, P);
    expect(ir.cues.map((c) => c.instrument)).toEqual(["tutti", "horn"]); // 1 ms apart: the first one stays
    expect(ir.cues[0]!.beatIndex).toBe(ir.events[0]!.beatIndex);
    expect(ir.beats[ir.cues[1]!.beatIndex]! - ir.leadInSec).toBeCloseTo(1.25, 4);
    expect(convertChart(bm([{ t: 1000, lane: 0, type: "tap" }]), 4000, P).cues).toEqual([]);
    expect(() => convertChart({ ...b, cues: [{ t: 4001, instrument: "horn" }] }, 4000, P)).toThrow(/cue at 4001 ms/);
  });

  it("puts side changes and dynamics on beats of their own", () => {
    const b: Beatmap = { ...bm([{ t: 1000, lane: 0, type: "tap" }]), sides: [{ t: 1250, side: 40 }], dynamics: [{ t: 1500, endT: 2250, kind: "sustain" }, { t: 2250, endT: 2250, kind: "cut", side: 140 }] };
    const ir = convertChart(b, 4000, P);
    const at = (i: number) => ir.beats[i]! - ir.leadInSec;
    expect(ir.sections.map((s) => s.side)).toEqual([90, 40]); // the centre from the end of the count-in, then the change
    expect(ir.sections[0]!.beatIndex).toBe(4);
    expect(at(ir.sections[1]!.beatIndex)).toBeCloseTo(1.25, 4);
    expect(ir.dynamics).toHaveLength(2);
    expect(ir.dynamics[0]).toMatchObject({ kind: "sustain", side: 40 }); // side defaults to the side playing then
    expect(at(ir.dynamics[0]!.beginBeat)).toBeCloseTo(1.5, 4);
    expect(at(ir.dynamics[0]!.endBeat)).toBeCloseTo(2.25, 4);
    expect(ir.dynamics[1]).toMatchObject({ kind: "cut", side: 140 });
    expect(ir.dynamics[1]!.beginBeat).toBe(ir.dynamics[1]!.endBeat);
    expect(ir.maxQuantizationErrorSec).toBeLessThan(0.001);
    expect(convertChart(bm([{ t: 1000, lane: 0, type: "tap" }]), 4000, P).sections).toEqual([]); // no sides: template behaviour
  });

  it("does not add the offset twice: note times stay audio-relative, only the grid moves", () => {
    const n: Note[] = [{ t: 1300, lane: 0, type: "tap" }];
    const plus = convertChart(bm(n, { offsetMs: 300 }), 4000, P);
    const minus = convertChart(bm(n, { offsetMs: -200 }), 4000, P);
    expect(plus.events[0]!.timeSec).toBeCloseTo(2 + 1.3, 6);
    expect(minus.events[0]!.timeSec).toBeCloseTo(2 + 1.3, 6);
    expect(plus.beats).toContain(Math.fround(2 + 0.3)); // first grid beat at offset
    expect(minus.beats).toContain(Math.fround(2 + 0.3)); // -200 + 500 ms
    expect(plus.beats.slice(0, 4)).toEqual([0, 0.5, 1, 1.5].map(Math.fround)); // count-in
  });

  it("accepts a note exactly at the end of the audio and rejects one past it", () => {
    expect(convertChart(bm([{ t: 3000, lane: 1, type: "tap" }]), 3000, P).events).toHaveLength(1);
    expect(() => convertChart(bm([{ t: 3001, lane: 1, type: "tap" }]), 3000, P)).toThrow(/outside the audio/);
  });

  it("rejects hold notes with a clear message instead of dropping them", () => {
    try {
      convertChart(bm([{ t: 100, lane: 2, type: "hold", durationMs: 500 }, { t: 900, lane: 0, type: "tap" }]), 3000, P);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ConversionError);
      expect((e as ConversionError).problems[0]).toMatch(/1 hold note\(s\) at 100 ms\/lane 2: hold is not supported/);
    }
  });

  it("rejects more simultaneous notes than the game uses and duplicate lanes", () => {
    const four = [0, 1, 2, 3].map((lane) => ({ t: 500, lane, type: "tap" as const }));
    expect(() => convertChart(bm(four), 3000, P)).toThrow(/4 gestures at 500 ms/);
    expect(() => convertChart(bm([{ t: 500, lane: 1, type: "tap" }, { t: 500, lane: 1, type: "tap" }]), 3000, P)).toThrow(/duplicate lane/);
  });

  it("handles an empty chart", () => {
    const ir = convertChart(bm([]), 2000, P);
    expect(ir.events).toEqual([]);
    expect(ir.applauseTimeSec).toBeGreaterThan(ir.leadInSec);
  });
});

describe("gesture profiles", () => {
  it("no profile or build claims in-game verification before the VR test", () => {
    expect(Object.values(PROFILES).every((p) => p.status !== "verified-in-game")).toBe(true);
    expect(KNOWN_BUILDS.every((b) => b.status !== "IN_GAME_VERIFIED")).toBe(true);
  });
  it("the build's default profile uses the token values read from the game's reflection data", () => {
    const v2 = getProfile(KNOWN_BUILDS[0]!.gestureProfile);
    expect(v2.status).toBe("tokens-confirmed-static");
    expect(v2.tokenNames).toEqual({ 0: "Up", 1: "Down", 2: "Left", 3: "Right", 4: "DownLeft", 5: "DownRight" });
    expect(v2.laneToToken.map((t) => v2.tokenNames[t])).toEqual(["Down", "Left", "Right", "Up", "DownLeft", "DownRight"]);
    expect(v2.supportsHold).toBe(false);
  });
  it("rejects invalid profiles and unknown ids", () => {
    const bad: GestureProfile = { ...PROFILES["maestro-27226664-hypothesis-v1"]!, laneToToken: [1, 1, 2, 3, 4, 5] };
    expect(() => validateProfile(bad)).toThrow(ProfileError);
    expect(() => getProfile("nope")).toThrow(/unknown gesture profile/);
  });
  it("matches the build only by exe hash and build id", () => {
    expect(matchProfile({ steamBuildId: "27226664", exeSha256: KNOWN_BUILDS[0]!.exeSha256 })?.status).toBe("STATIC_VERIFIED");
    expect(matchProfile({ steamBuildId: "27226664", exeSha256: "0".repeat(64) })).toBeUndefined();
    expect(matchProfile({ steamBuildId: "99999999", exeSha256: KNOWN_BUILDS[0]!.exeSha256 })).toBeUndefined();
  });
});

describe("package reader", () => {
  function zip(includeAudio: boolean, title = "Łódź – test ♫") {
    const audio = makeSineWav({ durationMs: 3000, sampleRate: 8000 });
    const p = newProject();
    p.meta = { id: "mcs-reader-test", title, artist: "Gen", mapper: "M", version: "1.0.0" };
    p.audio = { path: "audio.wav", durationMs: 3000, sha256: sha256Hex(audio) };
    p.difficulties = [{ id: "easy", name: "Easy", level: 1, notes: [{ t: 500, lane: 0, type: "tap" }] }];
    const f = join(tempDir("mcs-reader-"), "song.zip");
    writeFileSync(f, exportPackage(p, audio, { includeAudio }).zip);
    return f;
  }
  it("reads a valid ZIP with a Unicode title", () => {
    const s = readSong(zip(true));
    expect(s.manifest.title).toBe("Łódź – test ♫");
    expect(s.beatmaps.get("easy")!.notes).toHaveLength(1);
  });
  it("a ZIP without audio cannot be built", () => {
    expect(() => readSong(zip(false))).toThrow(/not valid for building/);
  });
  it("rejects a file that is not a song package", () => {
    const f = join(tempDir("mcs-reader-"), "x.zip");
    writeFileSync(f, "hello");
    expect(() => readSong(f)).toThrow();
  });
});

describe("audio", () => {
  it("parses the Ogg Vorbis fixture", () => {
    const info = parseOggVorbis(readFileSync(join(__dirname, "../../fixtures/audio/synthetic.ogg")));
    expect(info.channels).toBe(1);
    expect(info.sampleRate).toBe(44100);
    expect(info.durationSec).toBeCloseTo(2, 1);
  });
  it("rejects data that is not Ogg Vorbis", () => {
    expect(() => parseOggVorbis(Buffer.from("RIFF0000WAVE"))).toThrow(AudioError);
  });
  it.skipIf(!ffmpegAvailable())("converts to 48 kHz stereo with lead-in and tail", () => {
    const d = tempDir("mcs-audio-");
    const wav = join(d, "in.wav");
    writeFileSync(wav, makeSineWav({ durationMs: 3000, sampleRate: 22050 }));
    const info = convertForGame(wav, join(d, "out.ogg"), 2, 1);
    expect(info.channels).toBe(2);
    expect(info.sampleRate).toBe(48000);
    expect(info.durationSec).toBeCloseTo(6, 1);
  });
});

describe("hashes and paths", () => {
  it("name-map hashes match values read from the game's own packages", () => {
    expect(nameHashes("/Script/CoreUObject")).toEqual([18936, 15917]);
    expect(nameHashes("/Script/MaestroMeta")).toEqual([36427, 45114]);
  });
  it("FNV-1a 64 reference vectors", () => {
    expect(fnv64(new Uint8Array(), 0xcbf29ce484222325n)).toBe(0xcbf29ce484222325n);
    expect(fnv64(Buffer.from("a"), 0xcbf29ce484222325n)).toBe(0xaf63dc4c8601ec8cn);
    expect(pakPathHash("A/B.uasset", 7n)).toBe(pakPathHash("a/b.uasset", 7n));
  });
  it("maps pak paths to /Game paths with mount points", () => {
    expect(toGamePath("../../../", "Maestro/Content/LEVEL/Teatro/DA_Tracks.uasset")).toBe("/Game/LEVEL/Teatro/DA_Tracks.uasset");
    expect(toGamePath("../../../Maestro/Content/DLC/DLC_Magic/", "SCORES/x.uexp")).toBe("/Game/DLC/DLC_Magic/SCORES/x.uexp");
    expect(toPakPath("/Game/Mods/MCS/a/b", ".uasset")).toBe("Maestro/Content/Mods/MCS/a/b.uasset");
  });
});
