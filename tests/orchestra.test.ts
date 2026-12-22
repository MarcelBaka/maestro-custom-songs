import { describe, expect, it } from "vitest";
import { analyzeOnsets, autoElements, autoMap, ELEMENT_DENSITY, type Density } from "../src/core/automap";
import { sortCues } from "../src/core/beatmap-io";
import { dropLowNotes } from "../src/core/editing";
import { elementIssues, lineSideFor, sideAt } from "../src/core/orchestra";
import { SIDES, type Note, type SideChange } from "../src/core/types";
import { validateBeatmap } from "../src/core/validate";

const tap = (t: number, extra: Partial<Note> = {}): Note => ({ t, lane: 0, type: "tap", ...extra });

describe("long lines and circles, by the rules of the game's charts", () => {
  it("puts a long line on another side than the notes", () => {
    for (const s of SIDES) expect(lineSideFor(s)).not.toBe(s);
    expect([lineSideFor(90), lineSideFor(140), lineSideFor(40)]).toEqual([40, 90, 90]);
    const sides: SideChange[] = [{ t: 1000, side: 140 }];
    expect([sideAt(sides, 0), sideAt(sides, 1000)]).toEqual([90, 140]);
  });
  it("warns about hidden notes, overlapping lines and circles during a line", () => {
    const notes = [tap(1000), tap(2000), tap(5000)];
    const line = { t: 900, endT: 2500, kind: "contain" as const };
    expect(elementIssues({ notes, dynamics: [line] })[0]!.message).toMatch(/hides 2 notes/); // no side = the notes' own side
    expect(elementIssues({ notes, dynamics: [{ ...line, side: 40 }] })).toEqual([]);
    expect(elementIssues({ notes, dynamics: [{ ...line, side: 40 }, { t: 2400, endT: 3000, kind: "sustain", side: 40 }] })[0]!.message).toMatch(/before the previous one ends/);
    expect(elementIssues({ notes, dynamics: [{ ...line, side: 40 }], cues: [{ t: 2000, instrument: "horn" }, { t: 2500, instrument: "horn" }] })).toEqual([{ t: 2000, message: expect.stringMatching(/during a long line/) }]);
  });
  it("keeps one circle per time, in order", () => {
    expect(sortCues([{ t: 5, instrument: "horn" }, { t: 1, instrument: "tutti" }, { t: 5, instrument: "flute" }])).toEqual([{ t: 1, instrument: "tutti" }, { t: 5, instrument: "flute" }]);
  });
  it("takes the small blue notes out of an opened file and leaves the rest", () => {
    const d = [{ notes: [tap(1), tap(2, { low: true })] }, { notes: [tap(3, { accent: 2 })] }];
    expect(dropLowNotes(d)).toBe(1);
    expect(d).toEqual([{ notes: [tap(1)] }, { notes: [tap(3, { accent: 2 })] }]);
  });
});

describe("auto-map adds long lines and circles", () => {
  // two minutes at 120 BPM: a click on every beat over a tone that is loud, then quiet, in turns of 16 s
  const SR = 11025, seconds = 120, timing = { bpm: 120, offsetMs: 0, snap: 4 as const };
  const samples = new Float32Array(SR * seconds);
  for (let i = 0; i < samples.length; i++) {
    const t = i / SR, loud = Math.floor(t / 16) % 2 === 0 ? 0.6 : 0.08, inBeat = t % 0.5;
    samples[i] = loud * (0.4 * Math.sin(2 * Math.PI * 330 * t) + 0.6 * Math.exp(-inBeat / 0.03) * Math.sin(2 * Math.PI * 1500 * t));
  }
  const a = analyzeOnsets(samples, SR);
  const sides: SideChange[] = [{ t: 0, side: 115 }, { t: 40_000, side: 65 }];
  it.each(["easy", "normal", "hard"] as Density[])("%s: valid, spread out and without a single warning", (density) => {
    const notes = autoMap(a, timing, { density, durationMs: seconds * 1000 });
    const e = autoElements(a, timing, { density, durationMs: seconds * 1000, notes, sides });
    expect(validateBeatmap({ formatVersion: 1, timing, notes, sides, ...e }, seconds * 1000).issues).toEqual([]);
    expect(elementIssues({ notes, sides, ...e })).toEqual([]);
    const max = ELEMENT_DENSITY[density];
    expect(e.dynamics.length).toBeGreaterThan(0);
    expect(e.dynamics.length).toBeLessThanOrEqual(Math.ceil(2 * max.lines));
    expect(e.cues.length).toBeGreaterThan(2);
    expect(e.cues.length).toBeLessThanOrEqual(Math.ceil(2 * max.circles));
    expect(new Set(e.dynamics.map((d) => d.kind))).toEqual(new Set(["sustain", "contain"]));
    const isLoud = (t: number) => Math.floor(t / 16_000) % 2 === 0;
    for (const d of e.dynamics) expect(d.kind).toBe(isLoud(d.t) ? "sustain" : "contain"); // yellow where it is loud, blue where it is quiet
    expect(e.cues.every((c) => c.t > notes[0]!.t)).toBe(true); // no circle before the first gesture
    expect(e.cues.some((c) => c.instrument === "tutti")).toBe(true);
  });
  it("adds nothing to silence or to an empty map", () => {
    const silent = analyzeOnsets(new Float32Array(SR * 10), SR);
    expect(autoElements(silent, timing, { density: "easy", durationMs: 10_000, notes: [tap(1000), tap(8000)] })).toEqual({ dynamics: [], cues: [] });
    expect(autoElements(a, timing, { density: "easy", durationMs: 10_000, notes: [] })).toEqual({ dynamics: [], cues: [] });
  });
});
