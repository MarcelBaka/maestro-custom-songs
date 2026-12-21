import { sortNotes } from "./project";
import type { Note } from "./types";

/** Adds a note; a note already at (t, lane) is replaced. Result is sorted. */
export function addNote(notes: Note[], n: Note): Note[] {
  const clean: Note = n.type === "hold" ? { t: n.t, lane: n.lane, type: "hold", durationMs: Math.max(1, Math.round(n.durationMs ?? 1)) } : { t: n.t, lane: n.lane, type: "tap" };
  return sortNotes([...notes.filter((x) => !(x.t === n.t && x.lane === n.lane)), clean]);
}

/** Removes the note in `lane` closest to `ms` within `toleranceMs` (a hold counts along its whole length). */
export function removeNoteNear(notes: Note[], ms: number, lane: number, toleranceMs: number): Note[] {
  let best = -1;
  let bestDist = Infinity;
  notes.forEach((n, i) => {
    if (n.lane !== lane) return;
    const end = n.t + (n.durationMs ?? 0);
    const dist = ms < n.t ? n.t - ms : ms > end ? ms - end : 0;
    if (dist <= toleranceMs && dist < bestDist) {
      best = i;
      bestDist = dist;
    }
  });
  return best < 0 ? notes : notes.filter((_, i) => i !== best);
}

/** Notes that would block export because they end after the audio. */
export function notesPastEnd(notes: Note[], durationMs: number): Note[] {
  return notes.filter((n) => n.t + (n.durationMs ?? 0) > durationMs);
}

// ------------------------------------------------------------------ selection operations

/** Identity of a note in one difficulty: no two notes share time and lane. */
export const noteKey = (n: Pick<Note, "t" | "lane">): string => `${n.t}:${n.lane}`;

/** Notes inside a time range and set of lanes (a box drawn on the timeline). */
export function notesInBox(notes: Note[], fromMs: number, toMs: number, lanes: Set<number>): Set<string> {
  const [a, b] = fromMs <= toMs ? [fromMs, toMs] : [toMs, fromMs];
  return new Set(notes.filter((n) => lanes.has(n.lane) && n.t + (n.durationMs ?? 0) >= a && n.t <= b).map(noteKey));
}

/** Lane of the mirrored gesture: Up ↔ Down, Left ↔ Right (lanes 0=Down, 1=Left, 2=Right, 3=Up). */
/** Mirror: Down↔Up, Left↔Right, DownLeft↔DownRight. */
export const MIRROR_LANE = [3, 2, 1, 0, 5, 4] as const;

/** Applies `change` to the selected notes; a changed note that lands on another note replaces it. */
function transform(notes: Note[], keys: Set<string>, change: (n: Note) => Note): { notes: Note[]; keys: Set<string> } {
  const moved = notes.filter((n) => keys.has(noteKey(n))).map(change);
  let out = notes.filter((n) => !keys.has(noteKey(n)));
  for (const n of moved) out = addNote(out, n);
  return { notes: out, keys: new Set(moved.map(noteKey)) };
}

export function mirrorNotes(notes: Note[], keys: Set<string>) {
  return transform(notes, keys, (n) => ({ ...n, lane: MIRROR_LANE[n.lane]! }));
}

/** Moves the selection in time; refused (returns null) if any note would leave the song. */
export function shiftNotes(notes: Note[], keys: Set<string>, deltaMs: number, durationMs: number) {
  const sel = notes.filter((n) => keys.has(noteKey(n)));
  if (sel.some((n) => n.t + deltaMs < 0 || n.t + deltaMs + (n.durationMs ?? 0) > durationMs)) return null;
  return transform(notes, keys, (n) => ({ ...n, t: Math.round(n.t + deltaMs) }));
}

export function deleteNotes(notes: Note[], keys: Set<string>): Note[] {
  return notes.filter((n) => !keys.has(noteKey(n)));
}

/** Copied notes with times relative to the first one. */
export function copyNotes(notes: Note[], keys: Set<string>): Note[] {
  const sel = notes.filter((n) => keys.has(noteKey(n)));
  const t0 = Math.min(...sel.map((n) => n.t));
  return sel.map((n) => ({ ...n, t: n.t - t0 }));
}

/** Pastes copied notes starting at `atMs`; notes past the end of the song are left out. */
export function pasteNotes(notes: Note[], clip: Note[], atMs: number, durationMs: number) {
  let out = notes;
  const keys = new Set<string>();
  for (const c of clip) {
    const n = { ...c, t: Math.round(atMs + c.t) };
    if (n.t < 0 || n.t + (n.durationMs ?? 0) > durationMs) continue;
    out = addNote(out, n);
    keys.add(noteKey(n));
  }
  return { notes: out, keys };
}

export type NoteStyle = "normal" | "accent2" | "accent3";

/** Sets how the selected notes are conducted: normal or both hands (×2, ×3). Holds stay as they are. */
export function styleNotes(notes: Note[], keys: Set<string>, style: NoteStyle): Note[] {
  return notes.map((n) => {
    if (!keys.has(noteKey(n))) return n;
    const { accent: _a, low: _l, ...base } = n;
    if (style === "accent2") return { ...base, accent: 2 };
    if (style === "accent3") return { ...base, accent: 3 };
    return base;
  });
}

/**
 * The editor has no low notes (Maestro's small blue ones: players miss about half of them). Files may still
 * contain them, so they are taken out when a file is opened. Returns how many were removed.
 */
export function dropLowNotes(difficulties: Array<{ notes: Note[] }>): number {
  let n = 0;
  for (const d of difficulties) {
    const kept = d.notes.filter((x) => !x.low);
    n += d.notes.length - kept.length;
    d.notes = kept;
  }
  return n;
}
