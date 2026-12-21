/**
 * How Maestro's own charts place long lines (dynamics) and circles (cues), read from the 178 VR scores of build
 * 27226664, and the rules the editor and the auto-map follow because of it:
 * - a long line runs beside the notes, one or two sections to the left (5 554 of 6 168); on the notes' own side
 *   (7 %) there are practically no notes under it, because there the line hides them;
 * - long lines never overlap, and no circle ever comes during a line (0 of 11 468);
 * - there is never more than one circle at a time, and none before the first gesture.
 */
import { DEFAULT_SIDE, SIDES, type Cue, type Dynamics, type Note, type Side, type SideChange } from "./types";

/** The side playing at `ms`. */
export function sideAt(sides: readonly SideChange[], ms: number): Side {
  let side: Side = DEFAULT_SIDE;
  for (const s of [...sides].sort((a, b) => a.t - b.t)) if (s.t <= ms) side = s.side;
  return side;
}

/** Where a long line goes when the notes are on `active`: two sections to the left, or to the right at the left edge. */
export function lineSideFor(active: Side): Side {
  const i = SIDES.indexOf(active);
  return i >= 2 ? SIDES[i - 2]! : i === 1 ? SIDES[0] : SIDES[2];
}

export interface ElementIssue {
  t: number;
  message: string;
}

/** Placements the game's own charts never use (warnings: the game may still play them). */
export function elementIssues(d: { notes: readonly Note[]; sides?: readonly SideChange[]; dynamics?: readonly Dynamics[]; cues?: readonly Cue[] }): ElementIssue[] {
  const out: ElementIssue[] = [];
  const lines = [...(d.dynamics ?? [])].sort((a, b) => a.t - b.t);
  const sides = d.sides ?? [];
  let end = -1;
  for (const l of lines) {
    if (l.t < end) out.push({ t: l.t, message: "this long line starts before the previous one ends" });
    end = Math.max(end, l.endT);
    const active = sideAt(sides, l.t);
    const hidden = (l.side ?? active) === active && l.endT > l.t ? d.notes.filter((n) => n.t >= l.t && n.t < l.endT).length : 0;
    if (hidden) out.push({ t: l.t, message: `this long line lies on the notes' own side and hides ${hidden} note${hidden === 1 ? "" : "s"} — put it on another side` });
  }
  for (const c of d.cues ?? []) if (lines.some((l) => c.t >= l.t && c.t < l.endT)) out.push({ t: c.t, message: "this circle comes during a long line — the hand is busy" });
  return out.sort((a, b) => a.t - b.t);
}
