import { describe, expect, it } from "vitest";
import { cleanNote, gameElements } from "../src/core/beatmap-io";
import { MIRROR_LANE, styleNotes } from "../src/core/editing";
import { buildPackageFiles } from "../src/core/exporter";
import { sha256Hex } from "../src/core/hash";
import { projectFromPackage } from "../src/core/importer";
import { blocksGame, maestroIssues } from "../src/core/maestro-check";
import { newProject } from "../src/core/project";
import { MAESTRO_ORIGINAL_TAG, type Note } from "../src/core/types";
import { makeSineWav } from "../src/core/wav";

const tap = (t: number, lane: number, extra: Partial<Note> = {}): Note => ({ t, lane, type: "tap", ...extra });

describe("note styles", () => {
  it("sets both hands and normal on the selected notes only", () => {
    const notes = [tap(100, 0), tap(200, 3, { low: true })];
    const a = styleNotes(notes, new Set(["100:0"]), "accent3");
    expect(a[0]).toEqual(tap(100, 0, { accent: 3 }));
    expect(a[1]).toEqual(notes[1]);
    expect(styleNotes(a, new Set(["200:3"]), "accent2")[1]).toEqual(tap(200, 3, { accent: 2 })); // never both accent and low
    expect(styleNotes(a, new Set(["100:0"]), "normal")[0]).toEqual(tap(100, 0));
  });
  it("mirrors the diagonals onto each other", () => {
    expect(MIRROR_LANE[4]).toBe(5);
    expect(MIRROR_LANE[5]).toBe(4);
  });
  it("writes only the format's fields, optional ones when set", () => {
    expect(cleanNote({ ...tap(1, 2), accent: 2, extra: 1 } as Note)).toEqual({ t: 1, lane: 2, type: "tap", accent: 2 });
    expect(cleanNote(tap(1, 2, { low: true }))).toEqual({ t: 1, lane: 2, type: "tap", low: true });
    expect(gameElements({})).toEqual({}); // files without game elements stay exactly as before
    expect(gameElements({ sides: [{ t: 5, side: 40 }, { t: 1, side: 90 }], dynamics: [] })).toEqual({ sides: [{ t: 1, side: 90 }, { t: 5, side: 40 }] });
  });
});

describe("Maestro checks with game elements", () => {
  const kinds = (notes: Note[]) => maestroIssues(notes).map((i) => [i.t, i.kind, blocksGame(i)]);
  it("counts an accent as 2 or 3 gestures", () => {
    expect(kinds([tap(100, 0, { accent: 3 })])).toEqual([]);
    expect(kinds([tap(100, 0, { accent: 3 }), tap(100, 1)])).toContainEqual([100, "chord", true]);
  });
  it("refuses a low gesture that shares its beat", () => {
    expect(kinds([tap(100, 0, { low: true }), tap(100, 3)])).toContainEqual([100, "low", true]);
  });
  it("only warns about patterns the game's charts never use", () => {
    expect(kinds([tap(100, 4)])).toEqual([[100, "style", false]]); // a lone diagonal
    expect(kinds([tap(100, 4), tap(100, 5)])).toEqual([]); // the diagonal pair is a normal accent
    expect(kinds([tap(100, 0), tap(100, 3)])).toEqual([[100, "style", false], [100, "style", false]]); // mixed directions
  });
});

describe("export and import keep the game elements", () => {
  it("round-trips accents, low notes, diagonals, sides, dynamics and cues", () => {
    const wav = makeSineWav({ durationMs: 3000 });
    const p = newProject();
    p.meta = { id: "game-el", title: "G", artist: "A", mapper: "M", version: "1.0.0" };
    p.audio = { path: "a.wav", durationMs: 3000, sha256: sha256Hex(wav) };
    p.difficulties = [{
      id: "easy", name: "Easy", level: 1,
      notes: [tap(500, 0, { accent: 2 }), tap(1000, 4), tap(1000, 5), tap(1500, 1, { low: true })],
      sides: [{ t: 0, side: 90 }, { t: 1200, side: 140 }],
      dynamics: [{ t: 1500, endT: 2000, kind: "sustain" }, { t: 2000, endT: 2000, kind: "cut", side: 140 }],
      cues: [{ t: 600, instrument: "tutti" }, { t: 2500, instrument: "doubleBass" }],
    }];
    const out = buildPackageFiles(p, wav, true);
    const bm = JSON.parse(new TextDecoder().decode(out.files.get("easy.beatmap.json")!));
    expect(bm.notes[0]).toEqual({ t: 500, lane: 0, type: "tap", accent: 2 });
    expect(bm.dynamics[1]).toEqual({ t: 2000, endT: 2000, kind: "cut", side: 140 });
    const back = projectFromPackage(out.files, sha256Hex).project.difficulties[0]!;
    expect(back.notes).toEqual(p.difficulties[0]!.notes);
    expect(back.sides).toEqual(p.difficulties[0]!.sides);
    expect(back.dynamics).toEqual(p.difficulties[0]!.dynamics);
    expect(bm.cues).toEqual(p.difficulties[0]!.cues);
    expect(back.cues).toEqual(p.difficulties[0]!.cues);
    // a project without them exports the same beatmap as before (no new keys)
    p.difficulties[0] = { id: "easy", name: "Easy", level: 1, notes: [tap(500, 0)] };
    const plain = JSON.parse(new TextDecoder().decode(buildPackageFiles(p, wav, true).files.get("easy.beatmap.json")!));
    expect(Object.keys(plain).sort()).toEqual(["formatVersion", "notes", "timing"]);
  });
});

describe("study copies of Maestro's own songs", () => {
  it("cannot be exported", () => {
    const wav = makeSineWav({ durationMs: 2000 });
    const p = newProject();
    p.meta = { id: "maestro-dvorak", title: "D", artist: "A", mapper: "Maestro (original chart, study copy)", version: "1.0.0", tags: [MAESTRO_ORIGINAL_TAG] };
    p.audio = { path: "a.wav", durationMs: 2000, sha256: sha256Hex(wav) };
    p.difficulties = [{ id: "easy", name: "Easy", level: 1, notes: [tap(500, 0)] }];
    const issues = buildPackageFiles(p, wav, true).issues;
    expect(issues.some((i) => /study copy/.test(i.message))).toBe(true);
    p.meta.tags = [];
    expect(buildPackageFiles(p, wav, true).issues).toEqual([]);
  });
});
