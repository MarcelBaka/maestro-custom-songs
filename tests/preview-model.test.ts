import { describe, expect, it } from "vitest";
import { validateProject } from "../src/core/exporter";
import { issueTarget } from "../src/core/issue-target";
import { barBeat, beatLines, beatsBetween, clampLead, groupBeats, HitMap, linePhase, parseLayers } from "../src/core/preview-model";
import type { Note, Timing } from "../src/core/types";
import { sampleProject } from "./helpers";

const tap = (t: number, lane: number, accent?: 2 | 3): Note => ({ t, lane, type: "tap", ...(accent ? { accent } : {}) });
const timing: Timing = { bpm: 120, offsetMs: 430, snap: 4 };

describe("beats of the preview", () => {
  it("keeps the number and the kind of gestures that fall together", () => {
    const b = groupBeats([tap(1000, 5), tap(500, 0, 3), tap(1000, 4), tap(1600, 1)]);
    expect(b.map((x) => [x.t, x.marks.map((m) => m.lane), x.gapMs])).toEqual([[500, [0, 0, 0], 500], [1000, [4, 5], 500], [1600, [1], 600]]);
  });
  it("finds the visible ones in a long map", () => {
    const beats = groupBeats(Array.from({ length: 5000 }, (_, i) => tap(i * 100, i % 4)));
    expect(beatsBetween(beats, 250_000, 250_350).map((x) => x.t)).toEqual([250_000, 250_100, 250_200, 250_300]);
    expect(beatsBetween(beats, 900_000, 901_000)).toEqual([]);
  });
  it("counts bars from the offset of the project", () => {
    expect(barBeat(timing, 429)).toBeNull();
    expect(barBeat(timing, 430)).toMatchObject({ bar: 1, beat: 1 });
    expect(barBeat(timing, 430 + 500 * 5)).toMatchObject({ bar: 2, beat: 2 });
    // 126 BPM: the first beat of bar 13 is at 23 287.14 ms and stored as 23 287
    expect(barBeat({ bpm: 126, offsetMs: 430, snap: 4 }, Math.round(430 + 48 * (60000 / 126)))).toMatchObject({ bar: 13, beat: 1 });
    expect(barBeat({ ...timing, offsetMs: -200 }, 0)).toMatchObject({ bar: 1, beat: 1, part: expect.closeTo(0.4, 3) });
    expect(beatLines(timing, 400, 2500)).toEqual([{ t: 430, bar: 1 }, { t: 930 }, { t: 1430 }, { t: 1930 }, { t: 2430, bar: 2 }]);
    expect(beatLines({ ...timing, offsetMs: -200 }, -1000, 400)).toEqual([{ t: 300 }]); // nothing before the song
  });
  it("tells the start, the length and the end of a long line apart", () => {
    const d = { t: 1000, endT: 2000, kind: "sustain" as const };
    expect([999, 1000, 2000, 2001].map((ms) => linePhase(d, ms))).toEqual(["coming", "running", "running", "done"]);
    expect(linePhase({ ...d, endT: 1000, kind: "cut" }, 1100)).toBe("running");
  });
  it("reads stored view settings without trusting them", () => {
    expect([clampLead("2400"), clampLead(null), clampLead("x"), clampLead(99999), clampLead(1)]).toEqual([2400, 1600, 1600, 4000, 800]);
    expect(parseLayers('{"lines":false,"x":1}')).toEqual({ lines: false, circles: true, beats: true, performers: true });
    expect(parseLayers("{")).toEqual({ lines: true, circles: true, beats: true, performers: true });
  });
});

describe("clicks in the preview", () => {
  it("prefers the gesture in front and refuses a tie", () => {
    const h = new HitMap();
    h.add({ kind: "line", t: 0, what: "sustain" }, 50, 50, 100, 100);
    h.add({ kind: "note", t: 1, lane: 0 }, 50, 50, 20, 20);
    h.add({ kind: "note", t: 2, lane: 0 }, 50, 30, 20, 20);
    expect(h.pick(50, 48)).toMatchObject({ kind: "note", t: 1 });
    expect(h.pick(50, 32)).toMatchObject({ kind: "note", t: 2 });
    expect(h.pick(50, 40)).toBeUndefined(); // exactly between two gestures
    expect(h.pick(95, 95)).toMatchObject({ kind: "line" });
    expect(h.pick(300, 300)).toBeUndefined();
  });
});

describe("events behind validation issues", () => {
  it("points at the event in the right difficulty", () => {
    const { project } = sampleProject({ durationMs: 4000 });
    project.difficulties[1]!.notes.push(tap(9000, 2));
    project.difficulties[1]!.cues = [{ t: 9500, instrument: "tutti" }];
    const found = validateProject(project).map((i) => issueTarget(project, i.path));
    expect(found).toContainEqual({ diffIndex: 1, ref: { kind: "note", t: 9000, lane: 2 } });
    expect(found).toContainEqual({ diffIndex: 1, ref: { kind: "circle", t: 9500 } });
    expect(issueTarget(project, "song.json/title")).toBeUndefined();
    expect(issueTarget(project, "gone.beatmap.json/notes/0")).toBeUndefined();
  });
});
