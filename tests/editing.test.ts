import { describe, expect, it } from "vitest";
import { addNote, notesPastEnd, removeNoteNear } from "../src/core/editing";
import { History } from "../src/renderer/history";
import type { Note } from "../src/core/types";

describe("note editing (D4)", () => {
  it("adds sorted notes and replaces at the same (t, lane)", () => {
    let n: Note[] = [];
    n = addNote(n, { t: 500, lane: 1, type: "tap" });
    n = addNote(n, { t: 0, lane: 0, type: "tap" });
    n = addNote(n, { t: 500, lane: 1, type: "hold", durationMs: 250 });
    expect(n).toEqual([{ t: 0, lane: 0, type: "tap" }, { t: 500, lane: 1, type: "hold", durationMs: 250 }]);
  });
  it("strips durationMs from taps", () => {
    expect(addNote([], { t: 0, lane: 0, type: "tap", durationMs: 50 })).toEqual([{ t: 0, lane: 0, type: "tap" }]);
  });
  it("removes the nearest note in the lane, including along a hold", () => {
    const n: Note[] = [{ t: 0, lane: 0, type: "tap" }, { t: 100, lane: 0, type: "hold", durationMs: 400 }, { t: 300, lane: 1, type: "tap" }];
    expect(removeNoteNear(n, 350, 0, 10)).toEqual([n[0], n[2]]);
    expect(removeNoteNear(n, 5, 0, 10)).toEqual([n[1], n[2]]);
    expect(removeNoteNear(n, 800, 0, 10)).toBe(n);
  });
  it("finds notes past the end", () => {
    expect(notesPastEnd([{ t: 900, lane: 0, type: "hold", durationMs: 200 }, { t: 10, lane: 0, type: "tap" }], 1000)).toHaveLength(1);
  });
});

describe("undo/redo (D4)", () => {
  it("restores previous states and clears redo after a new edit", () => {
    const h = new History<{ v: number }>();
    let s = { v: 1 };
    h.record(s); s = { v: 2 };
    h.record(s); s = { v: 3 };
    s = h.undo(s)!; expect(s.v).toBe(2);
    s = h.undo(s)!; expect(s.v).toBe(1);
    expect(h.undo(s)).toBeUndefined();
    s = h.redo(s)!; expect(s.v).toBe(2);
    h.record(s); s = { v: 9 };
    expect(h.canRedo).toBe(false);
  });
});
