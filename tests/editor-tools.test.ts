import { describe, expect, it } from "vitest";
import { copyNotes, deleteNotes, mirrorNotes, noteKey, notesInBox, pasteNotes, shiftNotes } from "../src/core/editing";
import { exportPackage } from "../src/core/exporter";
import { sha256Hex } from "../src/core/hash";
import { projectFromPackage } from "../src/core/importer";
import { blocksGame, maestroIssues } from "../src/core/maestro-check";
import { PlayAlong } from "../src/core/play-along";
import { tapTempo } from "../src/core/tap-tempo";
import type { Note } from "../src/core/types";
import { safeUnzip } from "../src/core/zip";
import { sampleProject } from "./helpers";

const tap = (t: number, lane: number): Note => ({ t, lane, type: "tap" });
const keys = (...ns: Note[]) => new Set(ns.map(noteKey));

describe("Maestro checks while mapping", () => {
  it("flags holds, more than three notes at once and very dense gestures", () => {
    const issues = maestroIssues([
      tap(0, 0),
      { t: 500, lane: 1, type: "hold", durationMs: 250 },
      tap(1000, 0), tap(1000, 1), tap(1000, 2), tap(1000, 3),
      tap(1050, 0),
      tap(2000, 3),
    ]);
    const kinds = (t: number) => issues.filter((i) => i.t === t && i.kind !== "style").map((i) => i.kind);
    expect(kinds(0)).toEqual([]);
    expect(kinds(500)).toEqual(["hold"]);
    expect(kinds(1000)).toEqual(["chord", "chord", "chord", "chord"]);
    expect(kinds(1050)).toEqual(["dense"]);
    expect(kinds(2000)).toEqual([]);
    expect(issues.filter(blocksGame)).toHaveLength(5); // dense is only a warning
  });
  it("accepts up to three notes at once (mixed directions only warn)", () => {
    expect(maestroIssues([tap(0, 0), tap(0, 1), tap(0, 2)]).filter(blocksGame)).toEqual([]);
  });
});

describe("selection operations", () => {
  const notes = [tap(0, 0), tap(500, 1), tap(1000, 2), tap(1500, 3)];
  it("selects notes in a box of time and lanes", () => {
    expect(notesInBox(notes, 1200, 400, new Set([1, 2]))).toEqual(keys(notes[1]!, notes[2]!));
  });
  it("mirrors Up↔Down and Left↔Right", () => {
    const r = mirrorNotes(notes, keys(...notes));
    expect(r.notes.map((n) => n.lane)).toEqual([3, 2, 1, 0]);
    expect(r.keys).toEqual(keys(tap(0, 3), tap(500, 2), tap(1000, 1), tap(1500, 0)));
  });
  it("moves the selection, replacing notes it lands on, and refuses to leave the song", () => {
    const r = shiftNotes(notes, keys(notes[0]!), 1000, 4000)!;
    expect(r.notes).toEqual([tap(500, 1), tap(1000, 0), tap(1000, 2), tap(1500, 3)]);
    expect(shiftNotes(notes, keys(notes[3]!), 3000, 4000)).toBeNull();
    expect(shiftNotes(notes, keys(notes[0]!), -1, 4000)).toBeNull();
  });
  it("copies with relative times and pastes at a position, skipping notes past the end", () => {
    const clip = copyNotes(notes, keys(notes[1]!, notes[2]!));
    expect(clip).toEqual([tap(0, 1), tap(500, 2)]);
    const r = pasteNotes(notes, clip, 3600, 4000);
    expect(r.notes.map(noteKey)).toContain("3600:1");
    expect(r.notes.map(noteKey)).not.toContain("4100:2");
    expect(r.keys).toEqual(new Set(["3600:1"]));
  });
  it("deletes the selection", () => {
    expect(deleteNotes(notes, keys(notes[0]!, notes[3]!))).toEqual([tap(500, 1), tap(1000, 2)]);
  });
});

describe("tap tempo", () => {
  it("needs at least four taps", () => {
    expect(tapTempo([0, 500, 1000], false)).toBeNull();
  });
  it("gives the tempo from the median interval and ignores a doubled tap", () => {
    expect(tapTempo([0, 500, 1003, 1250, 1500, 1998, 2500], false)).toEqual({ bpm: 120 });
    expect(tapTempo([100, 731, 1362, 1993, 2624], false)).toEqual({ bpm: 95 }); // 95.09 snaps to a whole tempo
    expect(tapTempo([0, 615, 1231, 1846, 2462], false)).toEqual({ bpm: 97.5 });
  });
  it("gives the grid offset when tapping along with the playing song", () => {
    const r = tapTempo([1240, 1755, 2245, 2760, 3250, 3745], true)!;
    expect(r.bpm).toBe(120);
    expect(Math.abs(r.offsetMs! - 250)).toBeLessThan(15);
  });
  it("rejects taps far outside musical tempos", () => {
    expect(tapTempo([0, 50, 100, 150, 200], false)).toBeNull();
  });
});

describe("game-style preview scoring", () => {
  it("judges presses by distance to the note and counts misses and wrong presses", () => {
    const p = new PlayAlong([tap(1000, 0), tap(2000, 3), tap(3000, 1)]);
    expect(p.hit(1030, 0).judgement).toBe("perfect");
    expect(p.hit(2100, 3).judgement).toBe("good");
    expect(p.hit(2500, 2).judgement).toBe("wrong");
    expect(p.update(3200)).toEqual([2]);
    expect(p.counts).toEqual({ perfect: 1, good: 1, miss: 1 });
    expect(p.wrong).toBe(1);
    expect(p.maxCombo).toBe(2);
    expect(p.accuracy).toBeCloseTo(0.5);
  });
  it("does not count notes before the start position", () => {
    const p = new PlayAlong([tap(500, 0), tap(5000, 0)], 3000);
    p.update(4000);
    expect(p.counts.miss).toBe(0);
  });
});

describe("cover image", () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  it("exports the cover and opens it back", () => {
    const { project, audio } = sampleProject();
    project.cover = { path: "C:/art/My Cover.PNG" };
    const files = safeUnzip(exportPackage(project, audio, { includeAudio: true, cover: png }).zip);
    expect(files.get("cover.png")).toEqual(png);
    expect(JSON.parse(new TextDecoder().decode(files.get("song.json")!)).cover).toBe("cover.png");
    const r = projectFromPackage(files, sha256Hex);
    expect(r.coverFile).toBe("cover.png");
    expect(r.project.cover).toEqual({ path: "cover.png" });
  });
  it("blocks an unsupported cover format", () => {
    const { project, audio } = sampleProject();
    project.cover = { path: "cover.gif" };
    expect(() => exportPackage(project, audio, { includeAudio: true, cover: png })).toThrow();
  });
  it("exports without a cover when the project has none", () => {
    const { project, audio } = sampleProject();
    const files = safeUnzip(exportPackage(project, audio, { includeAudio: true }).zip);
    expect([...files.keys()].some((f) => f.startsWith("cover"))).toBe(false);
  });
});
