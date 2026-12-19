import type { Note } from "./types";

export type PlayIssueKind = "hold" | "chord" | "dense";
export interface PlayIssue {
  t: number;
  lane: number;
  kind: PlayIssueKind;
  message: string;
}

/** Notes Maestro reads as one gesture beat: at most this many at the same moment (1–3 tokens per beat). */
export const MAX_SIMULTANEOUS = 3;
/** Guideline only: gestures closer than this are very hard to conduct (the game's own limit is unknown). */
export const MIN_GAP_MS = 100;

/**
 * What the game cannot play or what is very hard to conduct, per note, so the editor can mark it while
 * mapping instead of the pak build refusing the song later. Mirrors the rules of the Unreal chart converter:
 * hold notes are unsupported (Maestro has no hold gesture), more than three notes at once are refused.
 */
export function maestroIssues(notes: Note[]): PlayIssue[] {
  const out: PlayIssue[] = [];
  const byTime = new Map<number, Note[]>();
  for (const n of notes) {
    if (n.type === "hold") out.push({ t: n.t, lane: n.lane, kind: "hold", message: "hold notes are not supported in Maestro (no hold gesture)" });
    byTime.set(n.t, [...(byTime.get(n.t) ?? []), n]);
  }
  for (const [t, group] of byTime) {
    if (group.length > MAX_SIMULTANEOUS) for (const n of group) out.push({ t, lane: n.lane, kind: "chord", message: `${group.length} notes at once — Maestro takes at most ${MAX_SIMULTANEOUS}` });
  }
  const times = [...byTime.keys()].sort((a, b) => a - b);
  for (let i = 1; i < times.length; i++) {
    const gap = times[i]! - times[i - 1]!;
    if (gap < MIN_GAP_MS) for (const n of byTime.get(times[i]!)!) out.push({ t: n.t, lane: n.lane, kind: "dense", message: `only ${gap} ms after the previous gesture — very hard to conduct` });
  }
  return out;
}

/** Notes the pak build would refuse (dense notes are only a warning). */
export function blocksGame(i: PlayIssue): boolean {
  return i.kind !== "dense";
}
