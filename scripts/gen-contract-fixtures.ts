/**
 * Regenerates fixtures/contracts — the shared test data used by both the TS and the C# validators.
 * Run: npx tsx scripts/gen-contract-fixtures.ts
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Hex } from "../src/core/hash";
import { makeSineWav } from "../src/core/wav";

const root = join(__dirname, "..", "fixtures", "contracts");
rmSync(root, { recursive: true, force: true });
mkdirSync(join(root, "files"), { recursive: true });
mkdirSync(join(root, "packages"), { recursive: true });

type Kind = "song" | "beatmap" | "index" | "package";
interface Case {
  name: string;
  kind: Kind;
  path: string;
  valid: boolean;
  codes: string[];
  audioDurationMs?: number;
  requireAudio?: boolean;
}
const cases: Case[] = [];
const write = (p: string, v: unknown) => writeFileSync(p, typeof v === "string" ? v : JSON.stringify(v, null, 2) + "\n");

const wav = makeSineWav({ durationMs: 2000, freq: 330, sampleRate: 8000 });
const wavSha = sha256Hex(wav);

const song = {
  formatVersion: 1,
  id: "fixture.song",
  title: "Fixture Zażółć",
  artist: "Synth",
  mapper: "Tester",
  version: "1.0.0",
  audio: { file: "audio.wav", sha256: wavSha, durationMs: 2000 },
  difficulties: [{ id: "normal", name: "Normal", file: "normal.beatmap.json", level: 3 }],
};
const beatmap = {
  formatVersion: 1,
  timing: { bpm: 120, offsetMs: 0, snap: 4 },
  notes: [
    { t: 0, lane: 0, type: "tap" },
    { t: 500, lane: 1, type: "tap" },
    { t: 500, lane: 2, type: "tap" },
    { t: 1000, lane: 3, type: "hold", durationMs: 500 },
  ],
};
const index = {
  formatVersion: 1,
  generatedAt: "2026-12-17T12:00:00Z",
  songs: [
    {
      id: "fixture.song",
      title: "Fixture",
      artist: "Synth",
      mapper: "Tester",
      version: "1.0.0",
      audioSha256: wavSha,
      packages: [{ variant: "full", url: "https://example.org/fixture.song-1.0.0.zip", sha256: "0".repeat(64), sizeBytes: 100 }],
    },
  ],
};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
function file(name: string, kind: Kind, value: unknown, valid: boolean, codes: string[] = [], extra: Partial<Case> = {}) {
  const path = `files/${name}.json`;
  write(join(root, path), value);
  cases.push({ name, kind, path, valid, codes, ...extra });
}

// --- song.json
file("song-valid", "song", song, true);
file("song-bad-id", "song", { ...clone(song), id: "../evil" }, false, ["E_SCHEMA"]);
file("song-missing-audio", "song", (({ audio: _a, ...r }) => r)(clone(song)), false, ["E_SCHEMA"]);
file("song-extra-prop", "song", { ...clone(song), hacked: true }, false, ["E_SCHEMA"]);
file("song-bad-version", "song", { ...clone(song), version: "1.0" }, false, ["E_SCHEMA"]);
file("song-audio-path-traversal", "song", { ...clone(song), audio: { ...song.audio, file: "..\\audio.wav" } }, false, ["E_SCHEMA"]);
file("song-bad-sha", "song", { ...clone(song), audio: { ...song.audio, sha256: "ABC" } }, false, ["E_SCHEMA"]);
file("song-format-version-2", "song", { ...clone(song), formatVersion: 2 }, false, ["E_SCHEMA"]);
file("song-no-difficulties", "song", { ...clone(song), difficulties: [] }, false, ["E_SCHEMA"]);
file(
  "song-duplicate-difficulty",
  "song",
  { ...clone(song), difficulties: [song.difficulties[0], { ...song.difficulties[0], name: "Again" }] },
  false,
  ["E_DUPLICATE_DIFFICULTY"],
);
file("song-polish-title", "song", { ...clone(song), title: "Łódź – żółta gęś", tags: ["polskie", "ąę"] }, true);

// --- beatmaps
file("beatmap-valid", "beatmap", beatmap, true, [], { audioDurationMs: 2000 });
file("beatmap-valid-no-duration", "beatmap", beatmap, true);
file("beatmap-empty-notes", "beatmap", { ...clone(beatmap), notes: [] }, true, [], { audioDurationMs: 2000 });
file("beatmap-bad-snap", "beatmap", { ...clone(beatmap), timing: { bpm: 120, offsetMs: 0, snap: 5 } }, false, ["E_SCHEMA"]);
file("beatmap-bpm-too-low", "beatmap", { ...clone(beatmap), timing: { bpm: 5, offsetMs: 0, snap: 4 } }, false, ["E_SCHEMA"]);
file("beatmap-lane-out-of-range", "beatmap", { ...clone(beatmap), notes: [{ t: 0, lane: 6, type: "tap" }] }, false, ["E_SCHEMA"]);
file("beatmap-negative-t", "beatmap", { ...clone(beatmap), notes: [{ t: -1, lane: 0, type: "tap" }] }, false, ["E_SCHEMA"]);
file("beatmap-fractional-t", "beatmap", { ...clone(beatmap), notes: [{ t: 1.5, lane: 0, type: "tap" }] }, false, ["E_SCHEMA"]);
file("beatmap-bad-type", "beatmap", { ...clone(beatmap), notes: [{ t: 0, lane: 0, type: "slide" }] }, false, ["E_SCHEMA"]);
file(
  "beatmap-unsorted",
  "beatmap",
  { ...clone(beatmap), notes: [{ t: 500, lane: 0, type: "tap" }, { t: 100, lane: 0, type: "tap" }] },
  false,
  ["E_NOTES_UNSORTED"],
);
file(
  "beatmap-duplicate",
  "beatmap",
  { ...clone(beatmap), notes: [{ t: 100, lane: 1, type: "tap" }, { t: 100, lane: 2, type: "tap" }, { t: 100, lane: 1, type: "tap" }] },
  false,
  ["E_NOTE_DUPLICATE"],
);
file("beatmap-hold-no-duration", "beatmap", { ...clone(beatmap), notes: [{ t: 0, lane: 0, type: "hold" }] }, false, ["E_HOLD_DURATION"]);
file("beatmap-tap-with-duration", "beatmap", { ...clone(beatmap), notes: [{ t: 0, lane: 0, type: "tap", durationMs: 10 }] }, false, ["E_HOLD_DURATION"]);
file("beatmap-note-past-end", "beatmap", { ...clone(beatmap), notes: [{ t: 2001, lane: 0, type: "tap" }] }, false, ["E_NOTE_PAST_END"], {
  audioDurationMs: 2000,
});
file("beatmap-note-at-end", "beatmap", { ...clone(beatmap), notes: [{ t: 2000, lane: 0, type: "tap" }] }, true, [], { audioDurationMs: 2000 });
file(
  "beatmap-hold-past-end",
  "beatmap",
  { ...clone(beatmap), notes: [{ t: 1800, lane: 0, type: "hold", durationMs: 201 }] },
  false,
  ["E_NOTE_PAST_END"],
  { audioDurationMs: 2000 },
);
file(
  "beatmap-multiple-errors",
  "beatmap",
  { ...clone(beatmap), notes: [{ t: 3000, lane: 0, type: "hold" }, { t: 100, lane: 0, type: "tap" }] },
  false,
  ["E_HOLD_DURATION", "E_NOTE_PAST_END", "E_NOTES_UNSORTED"],
  { audioDurationMs: 2000 },
);
// numbers past the 64-bit integer range: a validator that stores times as integers must not wrap them to negative
file(
  "beatmap-huge-time",
  "beatmap",
  { ...clone(beatmap), notes: [{ t: 1e19, lane: 0, type: "tap" }, { t: 500, lane: 1, type: "tap" }] },
  false,
  ["E_NOTE_PAST_END", "E_NOTES_UNSORTED"],
  { audioDurationMs: 2000 },
);
file("beatmap-huge-hold", "beatmap", { ...clone(beatmap), notes: [{ t: 2 ** 62, lane: 0, type: "hold", durationMs: 2 ** 62 }] }, false, ["E_NOTE_PAST_END"], {
  audioDurationMs: 2000,
});
file("beatmap-huge-dynamics", "beatmap", { ...clone(beatmap), dynamics: [{ t: 1e19, endT: 1e19, kind: "sustain" }] }, false, ["E_NOTE_PAST_END"], {
  audioDurationMs: 2000,
});

// --- optional game elements (accents, low, diagonals, sides, dynamics, cues)
file(
  "beatmap-game-elements-valid",
  "beatmap",
  {
    ...clone(beatmap),
    notes: [
      { t: 100, lane: 3, type: "tap", accent: 2 },
      { t: 500, lane: 4, type: "tap" },
      { t: 500, lane: 5, type: "tap" },
      { t: 900, lane: 0, type: "tap", low: true },
    ],
    sides: [{ t: 0, side: 90 }, { t: 800, side: 40 }],
    dynamics: [{ t: 200, endT: 700, kind: "sustain" }, { t: 700, endT: 700, kind: "cut", side: 90 }, { t: 1000, endT: 1500, kind: "contain", side: 140 }],
    cues: [{ t: 100, instrument: "tutti" }, { t: 900, instrument: "doubleBass" }],
  },
  true,
  [],
  { audioDurationMs: 2000 },
);
file("beatmap-bad-accent", "beatmap", { ...clone(beatmap), notes: [{ t: 0, lane: 0, type: "tap", accent: 4 }] }, false, ["E_SCHEMA"]);
file("beatmap-accent-and-low", "beatmap", { ...clone(beatmap), notes: [{ t: 0, lane: 0, type: "tap", accent: 2, low: true }] }, false, ["E_SCHEMA"]);
file("beatmap-bad-side", "beatmap", { ...clone(beatmap), sides: [{ t: 0, side: 100 }] }, false, ["E_SCHEMA"]);
file("beatmap-bad-dynamics-kind", "beatmap", { ...clone(beatmap), dynamics: [{ t: 0, endT: 10, kind: "fermata" }] }, false, ["E_SCHEMA"]);
file("beatmap-sides-unsorted", "beatmap", { ...clone(beatmap), sides: [{ t: 500, side: 90 }, { t: 500, side: 40 }] }, false, ["E_NOTES_UNSORTED"]);
file("beatmap-dynamics-backwards", "beatmap", { ...clone(beatmap), dynamics: [{ t: 500, endT: 400, kind: "sustain" }] }, false, ["E_HOLD_DURATION"]);
file("beatmap-bad-cue-instrument", "beatmap", { ...clone(beatmap), cues: [{ t: 0, instrument: "banjo" }] }, false, ["E_SCHEMA"]);
file("beatmap-cues-unsorted", "beatmap", { ...clone(beatmap), cues: [{ t: 500, instrument: "horn" }, { t: 500, instrument: "flute" }] }, false, ["E_NOTES_UNSORTED"]);
file("beatmap-cue-past-end", "beatmap", { ...clone(beatmap), cues: [{ t: 2500, instrument: "horn" }] }, false, ["E_NOTE_PAST_END"], { audioDurationMs: 2000 });
file("beatmap-dynamics-past-end", "beatmap", { ...clone(beatmap), dynamics: [{ t: 1500, endT: 2500, kind: "contain" }] }, false, ["E_NOTE_PAST_END"], { audioDurationMs: 2000 });

// --- index.json
file("index-valid", "index", index, true);
file("index-empty", "index", { ...clone(index), songs: [] }, true);
file("index-bad-date", "index", { ...clone(index), generatedAt: "yesterday" }, false, ["E_SCHEMA"]);
file("index-ftp-url", "index", (() => { const v = clone(index); v.songs[0]!.packages[0]!.url = "ftp://x/y.zip"; return v; })(), false, ["E_SCHEMA"]);
file("index-bad-variant", "index", (() => { const v = clone(index); (v.songs[0]!.packages[0] as { variant: string }).variant = "lite"; return v; })(), false, ["E_SCHEMA"]);
file("index-missing-packages", "index", (() => { const v = clone(index); (v.songs[0] as Partial<typeof v.songs[0]>).packages = undefined; return JSON.parse(JSON.stringify(v)); })(), false, ["E_SCHEMA"]);

// --- packages (directories with the flat package content)
function pkg(name: string, files: Record<string, unknown>, valid: boolean, codes: string[] = [], requireAudio = false) {
  const dir = join(root, "packages", name);
  mkdirSync(dir, { recursive: true });
  for (const [f, v] of Object.entries(files)) {
    if (v instanceof Uint8Array) writeFileSync(join(dir, f), v);
    else write(join(dir, f), v);
  }
  cases.push({ name, kind: "package", path: `packages/${name}`, valid, codes, requireAudio });
}
pkg("package-full", { "song.json": song, "normal.beatmap.json": beatmap, "audio.wav": wav }, true, [], true);
pkg("package-noaudio", { "song.json": song, "normal.beatmap.json": beatmap }, true);
pkg("package-noaudio-required", { "song.json": song, "normal.beatmap.json": beatmap }, false, ["E_MISSING_FILE"], true);
pkg("package-missing-beatmap", { "song.json": song, "audio.wav": wav }, false, ["E_MISSING_FILE"]);
pkg("package-bad-audio-hash", { "song.json": song, "normal.beatmap.json": beatmap, "audio.wav": makeSineWav({ durationMs: 2000, freq: 331, sampleRate: 8000 }) }, false, ["E_AUDIO_HASH"]);
pkg(
  "package-note-past-end",
  { "song.json": song, "normal.beatmap.json": { ...clone(beatmap), notes: [{ t: 2500, lane: 0, type: "tap" }] } },
  false,
  ["E_NOTE_PAST_END"],
);
pkg("package-invalid-json", { "song.json": song, "normal.beatmap.json": "{ not json" }, false, ["E_SCHEMA"]);
pkg(
  "package-bad-unicode-escape",
  { "song.json": JSON.stringify(song, null, 2).replace("Fixture", "\\u 41 "), "normal.beatmap.json": beatmap },
  false,
  ["E_SCHEMA"],
);
pkg("package-no-manifest", { "normal.beatmap.json": beatmap }, false, ["E_MISSING_FILE"]);

write(join(root, "cases.json"), { description: "Shared validator cases. codes = set of distinct error codes expected.", cases });
console.log(`wrote ${cases.length} cases to ${root}`);
