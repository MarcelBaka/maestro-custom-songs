import type { Beatmap, Cue, Dynamics, Note, SideChange } from "./types";

/** A note as written to a beatmap file: only the fields the format defines, optional ones only when set. */
export function cleanNote(n: Note): Note {
  const out: Note = n.type === "hold" ? { t: n.t, lane: n.lane, type: "hold", durationMs: n.durationMs as number } : { t: n.t, lane: n.lane, type: "tap" };
  if (n.accent === 2 || n.accent === 3) out.accent = n.accent;
  else if (n.low) out.low = true;
  return out;
}

export function sortSides(sides: readonly SideChange[]): SideChange[] {
  return [...sides].sort((a, b) => a.t - b.t).map((s) => ({ t: s.t, side: s.side }));
}

export function sortDynamics(dyn: readonly Dynamics[]): Dynamics[] {
  return [...dyn]
    .sort((a, b) => a.t - b.t || a.endT - b.endT)
    .map((d) => ({ t: d.t, endT: d.endT, kind: d.kind, ...(d.side !== undefined ? { side: d.side } : {}) }));
}

/** Cues in order, one per time (the game never has two at once): the last one set wins. */
export function sortCues(cues: readonly Cue[]): Cue[] {
  const byTime = new Map(cues.map((c) => [c.t, { t: c.t, instrument: c.instrument }]));
  return [...byTime.values()].sort((a, b) => a.t - b.t);
}

/** The optional game-element fields of a beatmap, present only when used (files without them stay as before). */
export function gameElements(src: { sides?: readonly SideChange[]; dynamics?: readonly Dynamics[]; cues?: readonly Cue[] }): Pick<Beatmap, "sides" | "dynamics" | "cues"> {
  return {
    ...(src.sides?.length ? { sides: sortSides(src.sides) } : {}),
    ...(src.dynamics?.length ? { dynamics: sortDynamics(src.dynamics) } : {}),
    ...(src.cues?.length ? { cues: sortCues(src.cues) } : {}),
  };
}
