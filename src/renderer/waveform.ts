import type { PlayIssueKind } from "../core/maestro-check";
import { DEFAULT_THEME, THEMES, type Theme } from "../core/themes";
import { CUE_NAMES, DEFAULT_SIDE, SIDE_NAMES, type Cue, type Dynamics, type DynamicsKind, type Note, type SideChange, type Timing } from "../core/types";

export const PEAK_MS = 5;

/** Min/max peaks per 5 ms window, mixed across channels. */
export function computePeaks(buf: AudioBuffer): Float32Array {
  const per = Math.max(1, Math.round((buf.sampleRate * PEAK_MS) / 1000));
  const n = Math.ceil(buf.length / per);
  const out = new Float32Array(n * 2);
  const chans = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
  for (let i = 0; i < n; i++) {
    let min = 1;
    let max = -1;
    const end = Math.min(buf.length, (i + 1) * per);
    for (let s = i * per; s < end; s++) {
      let v = 0;
      for (const ch of chans) v += ch[s]!;
      v /= chans.length;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    out[i * 2] = min;
    out[i * 2 + 1] = max;
  }
  return out;
}

export interface View {
  startMs: number;
  pxPerMs: number;
}

/** gutter: lane names on the left; ruler: time labels; wave: waveform strip; lanes: note rows. */
/** strip: the orchestra row (which side plays, long lines, circles) between the waveform and the lanes. */
export const LAYOUT = { gutter: 92, rulerH: 22, waveH: 76, stripH: 58, laneH: 50, lanes: 6 };

/**
 * Lanes as the game reads them: 0=Down, 1=Left, 2=Right, 3=Up, 4=DownLeft, 5=DownRight (gesture tokens).
 * Rows are drawn top to bottom as Up, Left, Right, Down, then the two diagonals.
 */
export const LANES: Record<number, { name: string; arrow: string; color: string; key: string }> = {
  0: { name: "Down", arrow: "↓", color: "#ff6b6b", key: "ArrowDown" },
  1: { name: "Left", arrow: "←", color: "#ffd166", key: "ArrowLeft" },
  2: { name: "Right", arrow: "→", color: "#06d6a0", key: "ArrowRight" },
  3: { name: "Up", arrow: "↑", color: "#4cc9f0", key: "ArrowUp" },
  4: { name: "DownLeft", arrow: "↙", color: "#c77dff", key: "z" },
  5: { name: "DownRight", arrow: "↘", color: "#ff9f68", key: "x" },
};
export const ROW_ORDER = [3, 1, 2, 0, 4, 5];

/** How the orchestra row names dynamics, and their colour: yellow and blue as in the game (seen in recordings), the others are ours. */
export const DYNAMICS_LOOK: Record<DynamicsKind, { label: string; short: string; color: () => string }> = {
  sustain: { label: "Long yellow line (hold)", short: "Hold", color: () => "#f5c518" },
  cut: { label: "Release (cut)", short: "Release", color: () => theme.bad },
  contain: { label: "Long blue line (hold low)", short: "Hold low", color: () => "#29b6f6" },
  crescendo: { label: "Louder (crescendo)", short: "Louder", color: () => theme.ok },
  decrescendo: { label: "Quieter (decrescendo)", short: "Quieter", color: () => "#a78bfa" },
};

/** Active look for the canvases (set by applyTheme in theme.ts). */
export let theme: Theme = THEMES[DEFAULT_THEME];
export function setCanvasTheme(t: Theme): void {
  theme = t;
  t.lanes.forEach((c, lane) => (LANES[lane]!.color = c));
}

const STRIP_TOP = LAYOUT.rulerH + LAYOUT.waveH;
const LANES_TOP = STRIP_TOP + LAYOUT.stripH;
/** Inside the orchestra row: top of the long lines and centre of the circles. */
const LINE_Y = 16, LINE_H = 16, CUE_Y = 46;
export const CANVAS_H = LANES_TOP + LAYOUT.laneH * LAYOUT.lanes;

export function msToX(v: View, ms: number): number {
  return LAYOUT.gutter + (ms - v.startMs) * v.pxPerMs;
}
export function xToMs(v: View, x: number): number {
  return v.startMs + (x - LAYOUT.gutter) / v.pxPerMs;
}
function rowY(lane: number): number {
  return LANES_TOP + ROW_ORDER.indexOf(lane) * LAYOUT.laneH;
}
/** Lane under the pointer, or undefined over the ruler/waveform. */
export function laneAt(y: number): number | undefined {
  if (y < LANES_TOP) return undefined;
  const row = Math.floor((y - LANES_TOP) / LAYOUT.laneH);
  return row >= 0 && row < LAYOUT.lanes ? ROW_ORDER[row] : undefined;
}
export function inGutter(x: number): boolean {
  return x < LAYOUT.gutter;
}

function fmtTime(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

export interface DrawState {
  view: View;
  peaks: Float32Array | null;
  durationMs: number;
  timing: Timing;
  notes: Note[];
  positionMs: number;
  hover?: { ms: number; lane: number; remove: boolean };
  /** Selected notes (noteKey). */
  selected?: Set<string>;
  /** Notes Maestro cannot play (or that are very dense), by noteKey. */
  flagged?: Map<string, PlayIssueKind>;
  /** Selection box being drawn, in canvas pixels. */
  box?: { x0: number; y0: number; x1: number; y1: number };
  /** Selected notes are drawn shifted by this while dragging. */
  dragDeltaMs?: number;
  /** Orchestra row: which side plays, long lines (dynamics) and circles (cues). */
  sides?: SideChange[];
  dynamics?: Dynamics[];
  cues?: Cue[];
  /** A long line being drawn with the mouse. */
  lineDraft?: Dynamics;
}

/** Part of the orchestra row under the pointer: sides, long lines or circles. */
export function stripPart(y: number): "side" | "line" | "cue" | undefined {
  const d = y - STRIP_TOP;
  if (d < 0 || d >= LAYOUT.stripH) return undefined;
  return d < LINE_Y - 1 ? "side" : d < CUE_Y - 10 ? "line" : "cue";
}

/** Row top (px) of a lane, for hit tests outside this module. */
export function laneRowY(lane: number): number {
  return rowY(lane);
}

export function draw(canvas: HTMLCanvasElement, s: DrawState): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = CANVAS_H;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.height = `${h}px`;
  }
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = theme.canvas.bg;
  g.fillRect(0, 0, w, h);
  const { view } = s;
  const G = LAYOUT.gutter;
  const endMs = xToMs(view, w);
  const waveTop = LAYOUT.rulerH;

  // lane rows (tinted with their gesture colour)
  for (const lane of ROW_ORDER) {
    const y = rowY(lane);
    g.fillStyle = LANES[lane]!.color + (theme.dark ? "10" : "14");
    g.fillRect(G, y, w - G, LAYOUT.laneH);
    g.strokeStyle = theme.canvas.rowLine;
    g.beginPath();
    g.moveTo(G, y + 0.5);
    g.lineTo(w, y + 0.5);
    g.stroke();
  }

  if (!s.peaks) {
    // empty state: say what to do instead of silently ignoring clicks
    g.fillStyle = theme.text;
    g.font = `600 18px ${theme.font}`;
    g.textAlign = "center";
    g.fillText("Start by importing a song", G + (w - G) / 2, LANES_TOP + 70);
    g.fillStyle = theme.muted;
    g.font = `14px ${theme.font}`;
    g.fillText("Click anywhere here, or use “Import Audio”. OGG, MP3 or WAV.", G + (w - G) / 2, LANES_TOP + 98);
    g.textAlign = "left";
  } else {
    // beat grid: bars strong, beats medium, grid subdivisions faint
    const beat = 60000 / s.timing.bpm;
    const sub = beat / s.timing.snap;
    const subPx = sub * view.pxPerMs;
    const barPx = beat * 4 * view.pxPerMs;
    const labelEvery = Math.max(1, Math.ceil(56 / barPx));
    const firstTick = Math.ceil((view.startMs - s.timing.offsetMs) / sub);
    g.font = `11px ${theme.font}`;
    for (let k = firstTick; s.timing.offsetMs + k * sub < endMs; k++) {
      const ms = s.timing.offsetMs + k * sub;
      if (ms < 0 || ms > s.durationMs) continue;
      const x = Math.round(msToX(view, ms)) + 0.5;
      if (x < G) continue;
      const isBeat = k % s.timing.snap === 0;
      const bar = k / s.timing.snap / 4;
      const isBar = isBeat && Number.isInteger(bar);
      if (!isBeat && subPx < 7) continue;
      g.strokeStyle = isBar ? theme.canvas.bar : isBeat ? theme.canvas.beat : theme.canvas.sub;
      g.beginPath();
      g.moveTo(x, isBar ? 0 : waveTop);
      g.lineTo(x, h);
      g.stroke();
      if (isBar && bar % labelEvery === 0) {
        g.fillStyle = theme.muted;
        g.fillText(fmtTime(ms), x + 4, 15);
      }
    }

    // waveform
    const mid = waveTop + LAYOUT.waveH / 2;
    const amp = LAYOUT.waveH / 2 - 6;
    g.fillStyle = theme.canvas.wave;
    for (let x = G; x < w; x++) {
      const a = Math.floor(xToMs(view, x) / PEAK_MS);
      const b = Math.max(a + 1, Math.floor(xToMs(view, x + 1) / PEAK_MS));
      let min = 1;
      let max = -1;
      for (let i = Math.max(0, a); i < Math.min(b, s.peaks.length / 2); i++) {
        if (s.peaks[i * 2]! < min) min = s.peaks[i * 2]!;
        if (s.peaks[i * 2 + 1]! > max) max = s.peaks[i * 2 + 1]!;
      }
      if (max >= min) g.fillRect(x, mid - max * amp, 1, Math.max(1, (max - min) * amp));
    }

    drawOrchestraRow(g, s, w);

    // after the end of the audio: notes there block the export
    const endX = Math.max(G, msToX(view, s.durationMs));
    if (endX < w) {
      g.fillStyle = theme.bad + "1f";
      g.fillRect(endX, 0, w - endX, h);
      g.fillStyle = theme.bad;
      g.fillText("end of song", endX + 6, waveTop + 14);
    }

    // notes: rounded markers with the gesture arrow
    const size = 34;
    for (const n of s.notes) {
      const key = `${n.t}:${n.lane}`;
      const isSel = !!s.selected?.has(key);
      const shift = isSel && s.dragDeltaMs ? s.dragDeltaMs : 0;
      const x = msToX(view, n.t + shift);
      const x2 = msToX(view, n.t + shift + (n.durationMs ?? 0));
      if (x2 < G - size || x > w + size) continue;
      const y = rowY(n.lane) + (LAYOUT.laneH - size) / 2;
      const past = n.t + (n.durationMs ?? 0) > s.durationMs;
      const color = past ? theme.bad : LANES[n.lane]!.color;
      if (n.type === "hold") {
        g.fillStyle = color + "66";
        roundRect(g, x, y + 10, Math.max(0, x2 - x), size - 20, 6);
        g.fill();
      }
      if (n.accent) {
        // both hands: a thick gold frame and the count, like the game's yellow notes
        g.strokeStyle = "#f5c518";
        g.lineWidth = 4;
        roundRect(g, x - size / 2 - 3, y - 3, size + 6, size + 6, theme.canvas.noteRadius + 3);
        g.stroke();
        g.lineWidth = 1;
      }
      g.fillStyle = color;
      roundRect(g, x - size / 2, y, size, size, theme.canvas.noteRadius);
      g.fill();
      g.fillStyle = theme.canvas.noteText;
      g.font = `bold 20px ${theme.font}`;
      g.textAlign = "center";
      g.fillText(LANES[n.lane]!.arrow, x, y + size / 2 + 7);
      if (n.accent) {
        g.fillStyle = "#f5c518";
        g.font = `bold 12px ${theme.font}`;
        g.fillText(`×${n.accent}`, x - size / 2 + 2, y - 6);
      }
      g.textAlign = "left";
      const flag = s.flagged?.get(key);
      if (flag) {
        // red ring: the game cannot play it; amber: only a warning (very dense, or a pattern the game does not use)
        const col = flag === "dense" || flag === "style" ? theme.warn : theme.bad;
        g.strokeStyle = col;
        g.lineWidth = 3;
        roundRect(g, x - size / 2 - 4, y - 4, size + 8, size + 8, 10);
        g.stroke();
        g.lineWidth = 1;
        g.fillStyle = col;
        g.beginPath();
        g.arc(x + size / 2, y, 8, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = theme.canvas.bg;
        g.font = `bold 12px ${theme.font}`;
        g.textAlign = "center";
        g.fillText("!", x + size / 2, y + 4);
        g.textAlign = "left";
      }
      if (isSel) {
        g.strokeStyle = theme.canvas.strong;
        g.lineWidth = 2;
        g.setLineDash([4, 3]);
        roundRect(g, x - size / 2 - 6, y - 6, size + 12, size + 12, 12);
        g.stroke();
        g.setLineDash([]);
        g.lineWidth = 1;
      }
    }
    if (s.box) {
      const bx = Math.min(s.box.x0, s.box.x1), by = Math.min(s.box.y0, s.box.y1);
      g.fillStyle = theme.accent + "1f";
      g.fillRect(bx, by, Math.abs(s.box.x1 - s.box.x0), Math.abs(s.box.y1 - s.box.y0));
      g.strokeStyle = theme.accent;
      g.setLineDash([5, 4]);
      g.strokeRect(bx + 0.5, by + 0.5, Math.abs(s.box.x1 - s.box.x0), Math.abs(s.box.y1 - s.box.y0));
      g.setLineDash([]);
    }

    // hover preview: ghost note to add, or a cross over the note a click would remove
    if (s.hover) {
      const x = msToX(view, s.hover.ms);
      const y = rowY(s.hover.lane) + (LAYOUT.laneH - size) / 2;
      if (s.hover.remove) {
        g.strokeStyle = theme.canvas.strong;
        g.lineWidth = 2;
        roundRect(g, x - size / 2 - 3, y - 3, size + 6, size + 6, 10);
        g.stroke();
        g.lineWidth = 1;
      } else if (x >= G) {
        g.globalAlpha = 0.35;
        g.fillStyle = LANES[s.hover.lane]!.color;
        roundRect(g, x - size / 2, y, size, size, theme.canvas.noteRadius);
        g.fill();
        g.globalAlpha = 1;
      }
    }

    // playhead
    const px = Math.round(msToX(view, s.positionMs)) + 0.5;
    if (px >= G) {
      g.strokeStyle = theme.canvas.strong;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(px, 0);
      g.lineTo(px, h);
      g.stroke();
      g.lineWidth = 1;
    }
  }

  // gutter: lane names, drawn last so nothing scrolls over them
  g.fillStyle = theme.canvas.gutter;
  g.fillRect(0, 0, G, h);
  g.strokeStyle = theme.line;
  g.beginPath();
  g.moveTo(G - 0.5, 0);
  g.lineTo(G - 0.5, h);
  g.stroke();
  g.font = `12px ${theme.font}`;
  g.fillStyle = theme.muted;
  g.fillText("Song", 12, waveTop + LAYOUT.waveH / 2 + 4);
  g.font = `11px ${theme.font}`;
  g.fillText("Side", 12, STRIP_TOP + 11);
  g.fillText("Long lines", 12, STRIP_TOP + LINE_Y + 12);
  g.fillText("Circles", 12, STRIP_TOP + CUE_Y + 4);
  for (const lane of ROW_ORDER) {
    const y = rowY(lane) + LAYOUT.laneH / 2;
    const info = LANES[lane]!;
    g.fillStyle = info.color;
    g.font = `bold 20px ${theme.font}`;
    g.fillText(info.arrow, 12, y + 7);
    g.font = `600 13px ${theme.font}`;
    g.fillStyle = theme.text;
    g.fillText(info.name, 38, y + 5);
  }
}

/** The orchestra row: side bands (which side plays from when), long lines (hold, hold low, …) and circles (cues). */
function drawOrchestraRow(g: CanvasRenderingContext2D, s: DrawState, w: number): void {
  const G = LAYOUT.gutter, top = STRIP_TOP, hgt = LAYOUT.stripH;
  g.fillStyle = theme.canvas.gutter;
  g.fillRect(G, top, w - G, hgt);
  g.strokeStyle = theme.canvas.rowLine;
  g.beginPath();
  g.moveTo(G, top + 0.5);
  g.lineTo(w, top + 0.5);
  g.stroke();
  const sides = [...(s.sides ?? [])].sort((a, b) => a.t - b.t);
  if (sides.length) {
    const segs = sides[0]!.t > 0 ? [{ t: 0, side: DEFAULT_SIDE }, ...sides] : sides;
    segs.forEach((seg, i) => {
      const x0 = Math.max(G, msToX(s.view, seg.t));
      const x1 = Math.min(w, msToX(s.view, segs[i + 1]?.t ?? s.durationMs));
      if (x1 <= x0) return;
      // shade by position: one end light, the other dark, the centre in between
      const k = (seg.side - 40) / 125;
      g.fillStyle = theme.accent + Math.round(16 + k * 40).toString(16).padStart(2, "0");
      g.fillRect(x0, top + 1, x1 - x0, 12);
      g.fillStyle = theme.text;
      g.font = `600 10px ${theme.font}`;
      if (x1 - x0 > 46) g.fillText(SIDE_NAMES[seg.side], x0 + 4, top + 11);
      g.fillStyle = theme.accent;
      g.fillRect(x0, top + 1, 2, 12);
    });
  } else {
    g.fillStyle = theme.muted;
    g.font = `10px ${theme.font}`;
    g.fillText("side: centre for the whole song — set sides in the Orchestra panel below", G + 6, top + 11);
  }
  for (const d of [...(s.dynamics ?? []), ...(s.lineDraft ? [s.lineDraft] : [])]) {
    const x0 = msToX(s.view, d.t), x1 = Math.max(x0 + 8, msToX(s.view, d.endT));
    if (x1 < G || x0 > w) continue;
    const look = DYNAMICS_LOOK[d.kind];
    g.fillStyle = look.color();
    g.beginPath();
    g.roundRect(Math.max(G, x0), top + LINE_Y, Math.min(w, x1) - Math.max(G, x0), LINE_H, 4);
    g.fill();
    g.fillStyle = "#10131a";
    g.font = `600 10px ${theme.font}`;
    const label = `${look.short}${d.side ? ` · ${SIDE_NAMES[d.side]}` : ""}`;
    if (x1 - x0 > g.measureText(label).width + 8) g.fillText(label, Math.max(G, x0) + 4, top + LINE_Y + 12);
  }
  // circles: the game's double ring, with the musicians' name when there is room for it
  const cues = [...(s.cues ?? [])].sort((a, b) => a.t - b.t);
  cues.forEach((c, i) => {
    const x = msToX(s.view, c.t), y = top + CUE_Y;
    if (x < G - 10 || x > w + 10) return;
    drawRing(g, x, y, 8, 3, theme.text);
    const room = i + 1 < cues.length ? msToX(s.view, cues[i + 1]!.t) - x - 24 : 200;
    g.fillStyle = theme.muted;
    g.font = `10px ${theme.font}`;
    if (g.measureText(CUE_NAMES[c.instrument]).width < room) g.fillText(CUE_NAMES[c.instrument], x + 12, y + 4);
  });
}

/** Maestro's circle: an outer ring that closes on a small inner one. */
export function drawRing(g: CanvasRenderingContext2D, x: number, y: number, outer: number, inner: number, color: string): void {
  g.strokeStyle = color;
  g.lineWidth = 2;
  for (const r of [outer, inner]) {
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.stroke();
  }
  g.lineWidth = 1;
}
