import type { EnsembleId } from "../core/ensemble";
import type { Judgement } from "../core/play-along";
import { beatLines, beatsBetween, linePhase, refKey, type Beat, type EventRef, type HitMap, type LayerState } from "../core/preview-model";
import type { Cue, Dynamics, DynamicsKind, Note, SideChange, Timing } from "../core/types";
import { CUE_NAMES, SIDE_NAMES } from "../core/types";
import type { Loop } from "../core/transport";
import { drawRing, DYNAMICS_LOOK, fitCanvas, LANE_SHORT, LANES, ROW_ORDER, theme } from "./waveform";

/** How long a circle closes before the player has to point (about a second in the game). */
export const RING_MS = 1000;
/** How long events stay in sight after their time. */
export const TAIL_MS = 320;

export interface Flash { lane: number; text: string; color: string; at: number }

/** Everything both preview views draw. They read the map and the position; they never keep a time of their own. */
export interface PreviewScene {
  beats: readonly Beat[];
  sides: SideChange[];
  dynamics: Dynamics[];
  cues: Cue[];
  timing: Timing;
  positionMs: number;
  playing: boolean;
  leadMs: number;
  layers: LayerState;
  ensemble: EnsembleId;
  title: string;
  artist: string;
  /** While the user conducts with the keys: how each note went, and the totals. */
  judged?: (n: Note) => Judgement | undefined;
  counts?: Record<Judgement, number>;
  flashes: Flash[];
  now: number;
  /** While a loop plays: where the music jumps back. What lies behind it is drawn faintly. */
  loop?: Loop;
  selected: (key: string) => boolean;
  /** Event under the pointer (refKey). */
  hover?: string;
  /** Filled while drawing: where each event can be clicked. */
  hits: HitMap;
}

/** Opacity of an event: events behind the end of a playing loop are not going to happen now. */
export const inLoop = (s: PreviewScene, t: number): number => (s.loop && t >= s.loop.toMs ? 0.22 : 1);

/** A sign for each kind of long line, so that its colour is not the only difference. */
export const LINE_MARK: Record<DynamicsKind, string> = { sustain: "▲", contain: "▼", cut: "✕", crescendo: "<", decrescendo: ">" };
export const beatsLeft = (ms: number, beatMs: number): string => {
  const n = Math.max(0, ms) / beatMs;
  return ` · ${n.toFixed(1)}`;
};

/**
 * The map as falling notes: one column per gesture, long lines on their own track on the left, circles on their
 * own track on the right. An approximation to see rhythm and density, not the game's own picture.
 */
export function drawFalling(canvas: HTMLCanvasElement, s: PreviewScene): void {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  fitCanvas(canvas, w, h);
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bg = g.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, theme.canvas.previewTop);
  bg.addColorStop(1, theme.canvas.previewBottom);
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);
  g.textAlign = "center";

  const wide = w >= 620, edge = wide ? 120 : 62;
  const colW = Math.max(30, Math.min(84, (w - edge * 2 - 8) / ROW_ORDER.length)), total = colW * ROW_ORDER.length, left = (w - total) / 2;
  const hitY = h - 46, topY = 0, full = Math.min(20, colW / 2 - 3);
  const colX = (lane: number) => left + ROW_ORDER.indexOf(lane) * colW + colW / 2;
  const yOf = (t: number) => hitY - ((t - s.positionMs) / s.leadMs) * (hitY - topY);
  for (const lane of ROW_ORDER) {
    g.fillStyle = LANES[lane]!.color + "14";
    g.fillRect(colX(lane) - colW / 2 + 2, 0, colW - 4, hitY);
  }
  if (s.layers.beats) for (const l of beatLines(s.timing, s.positionMs, s.positionMs + s.leadMs)) {
    const y = Math.round(yOf(l.t)) + 0.5;
    g.strokeStyle = l.bar ? theme.canvas.bar : theme.canvas.beat;
    g.beginPath();
    g.moveTo(left, y);
    g.lineTo(left + total, y);
    g.stroke();
    if (!l.bar) continue;
    g.fillStyle = theme.muted;
    g.font = `600 10px ${theme.font}`;
    g.textAlign = "right";
    g.fillText(String(l.bar), left - 4, y + 3);
    g.textAlign = "center";
  }

  if (s.loop && s.loop.toMs <= s.positionMs + s.leadMs) {
    const y = Math.round(yOf(s.loop.toMs)) + 0.5;
    g.strokeStyle = g.fillStyle = theme.accent;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(left, y);
    g.lineTo(left + total, y);
    g.stroke();
    g.lineWidth = 1;
    g.font = `600 11px ${theme.font}`;
    g.fillText("⟲ back to A", left + total / 2, y - 5);
  }

  // long lines: their own track on the left
  const lineX = left - edge / 2 - 2, lw = Math.min(46, edge - 18), beatMs = 60000 / s.timing.bpm;
  if (s.layers.lines) for (const d of s.dynamics) {
    const phase = linePhase(d, s.positionMs);
    if (d.t - s.positionMs > s.leadMs || phase === "done") continue;
    const look = DYNAMICS_LOOK[d.kind], running = phase === "running", y0 = Math.max(0, yOf(Math.max(d.endT, d.t + 90))), y1 = Math.min(hitY, yOf(d.t));
    const ends = yOf(d.endT) > 0 && d.endT > d.t, ref: EventRef = { kind: "line", t: d.t, what: d.kind }, key = refKey(ref);
    g.globalAlpha = (running ? 0.95 : 0.6) * inLoop(s, d.t);
    g.fillStyle = look.color();
    g.beginPath();
    g.roundRect(lineX - lw / 2, y0, lw, Math.max(4, y1 - y0), 5);
    g.fill();
    g.globalAlpha = 1;
    g.fillStyle = theme.canvas.strong;
    g.fillRect(lineX - lw / 2, y1 - 2, lw, 3);
    if (ends) g.fillRect(lineX - lw / 2, y0, lw, 2);
    if (y1 - y0 > 20) {
      g.fillStyle = "#10131a";
      g.font = `700 14px ${theme.font}`;
      g.fillText(LINE_MARK[d.kind], lineX, y1 - 7);
    }
    g.fillStyle = running ? theme.text : theme.muted;
    g.font = `600 11px ${theme.font}`;
    if (running) {
      g.fillText(look.short, lineX, hitY + 16);
      g.font = `10px ${theme.font}`;
      g.fillText(`${d.endT > d.t ? `${beatsLeft(d.endT - s.positionMs, beatMs).slice(3)} beats` : ""}`, lineX, hitY + 30);
    }
    if (s.selected(key) || s.hover === key) outline(g, lineX - lw / 2 - 4, y0 - 4, lw + 8, y1 - y0 + 8, 7, s.selected(key));
    s.hits.add(ref, lineX, (y0 + y1) / 2, lw, Math.max(12, y1 - y0));
  }

  // hit line and the gesture each column stands for
  g.strokeStyle = theme.canvas.strong;
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(left, hitY);
  g.lineTo(left + total, hitY);
  g.stroke();
  g.lineWidth = 1;
  for (const lane of ROW_ORDER) {
    g.fillStyle = LANES[lane]!.color;
    g.font = `bold 15px ${theme.font}`;
    g.fillText(LANES[lane]!.arrow, colX(lane), hitY + 19);
    g.fillStyle = theme.muted;
    g.font = `${colW < 48 ? 9 : 11}px ${theme.font}`;
    g.fillText(LANE_SHORT[lane]!, colX(lane), hitY + 33);
  }

  for (const b of beatsBetween(s.beats, s.positionMs - TAIL_MS, s.positionMs + s.leadMs).reverse()) {
    const dt = b.t - s.positionMs, y = yOf(b.t);
    for (const n of b.notes) {
      const j = s.judged?.(n);
      if (j === "perfect" || j === "good" || (!s.judged && dt < -TAIL_MS / 2)) continue;
      const x = colX(n.lane), hh = Math.max(4, Math.min(full, (b.gapMs / s.leadMs) * hitY * 0.47)), key = refKey({ kind: "note", t: n.t, lane: n.lane });
      g.globalAlpha = (dt < 0 ? Math.max(0.15, 1 + dt / TAIL_MS) : j === "miss" ? 0.3 : 1) * inLoop(s, b.t);
      if (n.type === "hold") {
        // the game has no such gesture: drawn, but marked
        const top = Math.max(0, yOf(n.t + (n.durationMs ?? 0)));
        g.fillStyle = theme.bad + "55";
        g.fillRect(x - full / 2, top, full, Math.max(0, y - top));
        g.fillStyle = theme.bad;
        g.font = `600 9px ${theme.font}`;
        g.fillText("not in Maestro", x, Math.max(10, top - 3));
      }
      if (n.accent) {
        g.strokeStyle = "#f5c518";
        g.lineWidth = 4;
        g.beginPath();
        g.roundRect(x - full - 2, y - hh - 2, full * 2 + 4, hh * 2 + 4, Math.min(hh + 2, theme.canvas.noteRadius + 3));
        g.stroke();
        g.lineWidth = 1;
      }
      g.fillStyle = LANES[n.lane]!.color;
      g.beginPath();
      g.roundRect(x - full, y - hh, full * 2, hh * 2, Math.min(hh, theme.canvas.noteRadius));
      g.fill();
      if (hh >= 8) {
        g.fillStyle = theme.canvas.noteText;
        g.font = `bold ${Math.round(Math.min(20, hh * 1.25))}px ${theme.font}`;
        g.fillText(LANES[n.lane]!.arrow, x, y + hh * 0.42);
      }
      if (n.accent) {
        g.fillStyle = "#10131a";
        g.beginPath();
        g.roundRect(x + full - 8, y - hh - 7, 20, 13, 4);
        g.fill();
        g.fillStyle = "#f5c518";
        g.font = `bold 10px ${theme.font}`;
        g.fillText(`×${n.accent}`, x + full + 2, y - hh + 3);
      }
      if (n.low) { g.fillStyle = theme.text; g.fillRect(x - full, y + hh + 2, full * 2, 2); }
      g.globalAlpha = 1;
      if (s.selected(key) || s.hover === key) outline(g, x - full - 5, y - hh - 5, full * 2 + 10, hh * 2 + 10, theme.canvas.noteRadius + 4, s.selected(key));
      s.hits.add({ kind: "note", t: n.t, lane: n.lane }, x, y, full * 2, Math.max(12, hh * 2));
    }
  }
  for (const f of s.judged ? s.flashes : []) {
    const age = s.now - f.at;
    if (age > 450) continue;
    g.globalAlpha = 1 - age / 450;
    g.fillStyle = f.color;
    g.font = `bold 13px ${theme.font}`;
    g.fillText(f.text, colX(f.lane), hitY - 12 - age / 20);
    g.globalAlpha = 1;
  }

  // circles: their own track on the right; the ring closes at the hit line
  const cueX = left + total + edge / 2 + 2;
  if (s.layers.circles) for (const c of s.cues) {
    const dt = c.t - s.positionMs;
    if (dt > s.leadMs || dt < -TAIL_MS) continue;
    const y = Math.min(hitY, yOf(c.t)), ref: EventRef = { kind: "circle", t: c.t }, key = refKey(ref), near = dt <= RING_MS;
    g.globalAlpha = inLoop(s, c.t);
    drawRing(g, cueX, y, 8 + (near ? 20 * Math.max(0, dt / RING_MS) : 20), 7, dt <= 0 ? theme.ok : near ? theme.canvas.strong : theme.muted);
    g.fillStyle = near ? theme.text : theme.muted;
    g.font = `${near ? "600 " : ""}${wide ? 12 : 10}px ${theme.font}`;
    wrap(CUE_NAMES[c.instrument]).forEach((t, i) => g.fillText(t, cueX, y + 42 + i * 11 > h - 2 ? y - 36 + i * 11 : y + 42 + i * 11));
    g.globalAlpha = 1;
    if (s.selected(key) || s.hover === key) outline(g, cueX - 31, y - 31, 62, 62, 31, s.selected(key));
    s.hits.add(ref, cueX, y, 56, 56);
  }
  const side = [...s.sides].reverse().find((x) => x.t <= s.positionMs)?.side ?? 90;
  g.fillStyle = theme.muted;
  g.font = `10px ${theme.font}`;
  // at the top of the circles' track, clear of the circle's own name at the hit line
  g.fillText("side", cueX, 14);
  g.fillStyle = theme.text;
  g.fillText(SIDE_NAMES[side], cueX, 26);
  g.textAlign = "left";
}

const wrap = (t: string): string[] => (t.length > 10 && t.includes(" ") ? [t.slice(0, t.indexOf(" ")), t.slice(t.indexOf(" ") + 1)] : [t]);

function outline(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, selected: boolean): void {
  g.strokeStyle = theme.canvas.strong;
  g.lineWidth = selected ? 2 : 1;
  if (selected) g.setLineDash([4, 3]);
  g.beginPath();
  g.roundRect(x, y, w, h, r);
  g.stroke();
  g.setLineDash([]);
  g.lineWidth = 1;
}
