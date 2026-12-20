import type { Note } from "./types";

export type PlayIssueKind = "hold" | "chord" | "low" | "dense" | "style";
export interface PlayIssue {
  t: number;
  lane: number;
  kind: PlayIssueKind;
  message: string;
}

/** Gestures Maestro reads on one beat: at most this many tokens (an accent counts 2 or 3). */
export const MAX_SIMULTANEOUS = 3;
/** Guideline only: gestures closer than this are very hard to conduct (the game's own limit is unknown). */
export const MIN_GAP_MS = 100;

/**
 * What the game cannot play or what is very hard to conduct, per note, so the editor can mark it while
 * mapping instead of the pak build refusing the song later. Mirrors the rules of the Unreal chart converter:
 * hold notes are unsupported (Maestro has no hold gesture), more than three notes at once are refused.
 */
/** Gestures a note stands for on its beat: an accent (both hands) counts 2 or 3. */
export function noteTokens(n: Note): number {
  return n.accent ?? 1;
}

const DIAGONAL = new Set([4, 5]);

export function maestroIssues(notes: Note[]): PlayIssue[] {
  const out: PlayIssue[] = [];
  const byTime = new Map<number, Note[]>();
  for (const n of notes) {
    if (n.type === "hold") out.push({ t: n.t, lane: n.lane, kind: "hold", message: "hold notes are not supported in Maestro (no hold gesture)" });
    byTime.set(n.t, [...(byTime.get(n.t) ?? []), n]);
  }
  for (const [t, group] of byTime) {
    const tokens = group.reduce((s, n) => s + noteTokens(n), 0);
    if (tokens > MAX_SIMULTANEOUS) for (const n of group) out.push({ t, lane: n.lane, kind: "chord", message: `${tokens} gestures at once (both-hands notes count 2 or 3) — Maestro takes at most ${MAX_SIMULTANEOUS}` });
    if (tokens > 1) for (const n of group) if (n.low) out.push({ t, lane: n.lane, kind: "low", message: "a low gesture must be alone on its beat — Maestro has no low accents" });
    // warnings only: patterns the game's own charts never use (it may still play them)
    const lanes = new Set(group.map((n) => n.lane));
    const diagonalPair = lanes.size === 2 && lanes.has(4) && lanes.has(5);
    if (tokens === 1 && DIAGONAL.has(group[0]!.lane)) out.push({ t, lane: group[0]!.lane, kind: "style", message: "the game uses diagonal gestures only in both-hands notes (with ×2 or together with the other diagonal)" });
    else if (lanes.size > 1 && !diagonalPair) for (const n of group) out.push({ t, lane: n.lane, kind: "style", message: "different directions at once — the game's both-hands notes repeat one direction (×2, ×3) or pair the two diagonals" });
  }
  const times = [...byTime.keys()].sort((a, b) => a - b);
  for (let i = 1; i < times.length; i++) {
    const gap = times[i]! - times[i - 1]!;
    if (gap < MIN_GAP_MS) for (const n of byTime.get(times[i]!)!) out.push({ t: n.t, lane: n.lane, kind: "dense", message: `only ${gap} ms after the previous gesture — very hard to conduct` });
  }
  return out;
}

/** Notes the pak build would refuse (dense notes and unusual styles are only warnings). */
export function blocksGame(i: PlayIssue): boolean {
  return i.kind !== "dense" && i.kind !== "style";
}
