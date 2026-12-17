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
