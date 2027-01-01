import type { Dynamics, Note, Timing } from "./types";

/** What the game preview shows at a moment, worked out from the map and the song position only. */

/** How far ahead gestures are visible. */
export const LEAD_MIN_MS = 800, LEAD_MAX_MS = 4000, LEAD_DEFAULT_MS = 1600;
export const clampLead = (v: unknown): number => {
  const n = Number(v);
  return v !== null && Number.isFinite(n) ? Math.round(Math.max(LEAD_MIN_MS, Math.min(LEAD_MAX_MS, n)) / 100) * 100 : LEAD_DEFAULT_MS;
};

export const LAYERS = ["lines", "circles", "beats", "performers"] as const;
export type Layer = (typeof LAYERS)[number];
export type LayerState = Record<Layer, boolean>;
export const ALL_LAYERS: LayerState = { lines: true, circles: true, beats: true, performers: true };
/** Stored choices, tolerant of anything: an unknown or missing layer is shown. */
export function parseLayers(text: string | null): LayerState {
  const out = { ...ALL_LAYERS };
  try {
    const v = JSON.parse(text ?? "null") as Partial<LayerState> | null;
    for (const l of LAYERS) if (v && v[l] === false) out[l] = false;
  } catch { /* damaged: show everything */ }
  return out;
}

/** Everything played on one beat. `marks` has one entry per arrow: both-hands notes have two or three. */
export interface Beat {
  t: number;
  notes: Note[];
  marks: Note[];
  /** Time to the closest other beat, so that dense places can be drawn smaller. */
  gapMs: number;
}

/** Notes grouped by time, in order. */
export function groupBeats(notes: readonly Note[]): Beat[] {
  const sorted = [...notes].sort((a, b) => a.t - b.t || a.lane - b.lane);
  const out: Beat[] = [];
  for (const n of sorted) {
    let g = out[out.length - 1];
    if (!g || g.t !== n.t) out.push((g = { t: n.t, notes: [], marks: [], gapMs: Infinity }));
    g.notes.push(n);
    for (let i = 0; i < (n.accent ?? 1); i++) g.marks.push(n);
  }
  out.forEach((g, i) => (g.gapMs = Math.min(i ? g.t - out[i - 1]!.t : Infinity, i + 1 < out.length ? out[i + 1]!.t - g.t : Infinity)));
  return out;
}

/** The beats with fromMs <= t <= toMs (binary search: long maps have thousands). */
export function beatsBetween(beats: readonly Beat[], fromMs: number, toMs: number): Beat[] {
  let lo = 0, hi = beats.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (beats[m]!.t < fromMs) lo = m + 1; else hi = m; }
  let end = lo;
  while (end < beats.length && beats[end]!.t <= toMs) end++;
  return beats.slice(lo, end);
}

/**
 * Bar and beat (both from 1) at a time; null before the first beat of the grid. Four beats to a bar, as on the
 * timeline. Stored times are whole milliseconds, so a note up to half a millisecond early is still on its beat.
 */
export function barBeat(timing: Timing, ms: number): { bar: number; beat: number; part: number } | null {
  const len = 60000 / timing.bpm, k = (ms - timing.offsetMs) / len, whole = Math.floor(k + 0.6 / len);
  if (whole < 0) return null;
  return { bar: Math.floor(whole / 4) + 1, beat: (whole % 4) + 1, part: Math.max(0, k - whole) };
}

/** Grid beats in a stretch of the song; `bar` is the bar's number on its first beat. */
export function beatLines(timing: Timing, fromMs: number, toMs: number): Array<{ t: number; bar?: number }> {
  const len = 60000 / timing.bpm, out: Array<{ t: number; bar?: number }> = [];
  for (let k = Math.max(0, Math.ceil((fromMs - timing.offsetMs) / len - 1e-6)); timing.offsetMs + k * len <= toMs; k++) {
    const t = timing.offsetMs + k * len;
    if (t >= 0) out.push(k % 4 === 0 ? { t, bar: k / 4 + 1 } : { t });
  }
  return out;
}

/** Where a long line is in its life. A release (cut) has no length: it is only coming or happening. */
export function linePhase(d: Dynamics, ms: number): "coming" | "running" | "done" {
  return ms < d.t ? "coming" : ms <= Math.max(d.endT, d.t + 150) ? "running" : "done";
}

/** An event of the map, whatever list it is in; what the timeline, the preview and the lists select. */
export type EventRef = { kind: "note"; t: number; lane: number } | { kind: "line"; t: number; what: Dynamics["kind"] } | { kind: "circle"; t: number } | { kind: "side"; t: number };
export const refKey = (r: EventRef): string => (r.kind === "note" ? `note:${r.t}:${r.lane}` : r.kind === "line" ? `line:${r.t}:${r.what}` : `${r.kind}:${r.t}`);

/** Places on the preview's canvas that belong to events, filled while drawing. */
export class HitMap {
  private readonly areas: Array<{ x: number; y: number; w: number; h: number; ref: EventRef }> = [];
  clear(): void {
    this.areas.length = 0;
  }
  /** A box around (x, y). */
  add(ref: EventRef, x: number, y: number, w: number, h: number): void {
    this.areas.push({ x, y, w, h, ref });
  }
  get size(): number {
    return this.areas.length;
  }
  /** Centre of an event's first area (for tests). */
  find(key: string): { x: number; y: number } | undefined {
    return this.areas.find((a) => refKey(a.ref) === key);
  }
  /**
   * The event under the pointer. Gestures win over circles and long lines behind them; between gestures the
   * closest centre wins, and a point exactly between two different ones belongs to neither.
   */
  pick(x: number, y: number, slack = 4): EventRef | undefined {
    const rank = { note: 0, circle: 1, line: 2, side: 3 } as const;
    const hits = this.areas
      .filter((a) => Math.abs(x - a.x) <= a.w / 2 + slack && Math.abs(y - a.y) <= a.h / 2 + slack)
      .map((a) => ({ a, rank: rank[a.ref.kind], d: Math.hypot(x - a.x, y - a.y) }))
      .sort((p, q) => p.rank - q.rank || p.d - q.d);
    const [first, second] = hits;
    if (!first) return undefined;
    if (second && second.rank === first.rank && second.d - first.d < 0.5 && refKey(second.a.ref) !== refKey(first.a.ref)) return undefined;
    return first.a.ref;
  }
}
