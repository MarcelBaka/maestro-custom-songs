import { loopRange, type LoopMarks } from "../core/transport";
import type { Note } from "../core/types";
import { fitCanvas, LAYOUT, theme, type View } from "./waveform";

export interface OverviewState {
  notes: Note[];
  durationMs: number;
  positionMs: number;
  view: View;
  /** Width of the timeline in px, to show which part is on screen. */
  timelineW: number;
  /** Times with a warning (false) or an error (true). */
  flags: Array<{ t: number; bad: boolean }>;
  loop: LoopMarks;
}

const cache = new WeakMap<Note[], { bins: number; max: number; counts: Uint16Array }>();
function density(notes: Note[], durationMs: number, bins: number): { max: number; counts: Uint16Array } {
  let c = cache.get(notes);
  if (!c || c.bins !== bins) {
    const counts = new Uint16Array(bins);
    for (const n of notes) { const i = Math.min(bins - 1, Math.floor((n.t / durationMs) * bins)); counts[i] = counts[i]! + 1; }
    cache.set(notes, (c = { bins, max: Math.max(1, ...counts), counts }));
  }
  return c;
}

/** The whole song in one strip: how dense it is, where the warnings are, the loop, and the part on screen. */
export function drawOverview(canvas: HTMLCanvasElement, s: OverviewState): void {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  fitCanvas(canvas, w, h);
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = theme.canvas.gutter;
  g.fillRect(0, 0, w, h);
  if (!s.durationMs) return;
  const x = (ms: number) => (ms / s.durationMs) * w;
  const bins = Math.max(20, Math.floor(w / 4)), d = density(s.notes, s.durationMs, bins), bw = w / bins;
  g.fillStyle = theme.canvas.wave + "99";
  for (let i = 0; i < bins; i++) if (d.counts[i]) { const bh = Math.max(2, (d.counts[i]! / d.max) * (h - 8)); g.fillRect(i * bw, h - bh, Math.max(1, bw - 1), bh); }
  for (const f of s.flags) { g.fillStyle = f.bad ? theme.bad : theme.warn; g.fillRect(x(f.t) - 1, 0, 2, 5); }
  const loop = loopRange(s.loop, s.durationMs);
  if (loop) {
    g.fillStyle = theme.accent + (s.loop.on ? "55" : "22");
    g.fillRect(x(loop.fromMs), 0, Math.max(2, x(loop.toMs) - x(loop.fromMs)), h);
  }
  const from = Math.max(0, x(s.view.startMs)), to = Math.min(w, x(s.view.startMs + (s.timelineW - LAYOUT.gutter) / s.view.pxPerMs));
  g.strokeStyle = theme.canvas.strong;
  g.lineWidth = 1.5;
  g.strokeRect(from + 0.75, 0.75, Math.max(4, to - from - 1.5), h - 1.5);
  g.fillStyle = theme.canvas.strong + "12";
  g.fillRect(from, 0, Math.max(4, to - from), h);
  g.fillStyle = theme.canvas.strong;
  g.fillRect(Math.round(x(s.positionMs)) - 1, 0, 2, h);
  g.lineWidth = 1;
}
