import type { Note, Timing } from "../core/types";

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

export const LAYOUT = { waveH: 140, laneH: 44, lanes: 4, rulerH: 18 };

export function msToX(v: View, ms: number): number {
  return (ms - v.startMs) * v.pxPerMs;
}
export function xToMs(v: View, x: number): number {
  return v.startMs + x / v.pxPerMs;
}
export function laneAt(y: number): number | undefined {
  const top = LAYOUT.rulerH + LAYOUT.waveH;
  if (y < top) return undefined;
  const l = Math.floor((y - top) / LAYOUT.laneH);
  return l >= 0 && l < LAYOUT.lanes ? l : undefined;
}

const LANE_COLORS = ["#ff6b6b", "#ffd166", "#06d6a0", "#4cc9f0"];

export function draw(
  canvas: HTMLCanvasElement,
  s: { view: View; peaks: Float32Array | null; durationMs: number; timing: Timing; notes: Note[]; positionMs: number; hover?: { ms: number; lane: number } },
): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = LAYOUT.rulerH + LAYOUT.waveH + LAYOUT.laneH * LAYOUT.lanes;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.height = `${h}px`;
  }
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = "#15171c";
  g.fillRect(0, 0, w, h);
  const { view } = s;
  const endMs = xToMs(view, w);
  const waveTop = LAYOUT.rulerH;
  const laneTop = waveTop + LAYOUT.waveH;

  // beat grid
  const beat = 60000 / s.timing.bpm;
  const sub = beat / s.timing.snap;
  const firstTick = Math.ceil((view.startMs - s.timing.offsetMs) / sub);
  const subPx = sub * view.pxPerMs;
  for (let k = firstTick; s.timing.offsetMs + k * sub < endMs; k++) {
    const ms = s.timing.offsetMs + k * sub;
    if (ms < 0 || ms > s.durationMs) continue;
    const x = Math.round(msToX(view, ms)) + 0.5;
    const isBeat = k % s.timing.snap === 0;
    const isBar = isBeat && (k / s.timing.snap) % 4 === 0;
    if (!isBeat && subPx < 6) continue;
    g.strokeStyle = isBar ? "#5a6170" : isBeat ? "#3a404c" : "#262a33";
    g.beginPath();
    g.moveTo(x, isBeat ? 0 : waveTop);
    g.lineTo(x, h);
    g.stroke();
    if (isBar) {
      g.fillStyle = "#8a93a6";
      g.font = "11px system-ui";
      g.fillText(String(k / s.timing.snap / 4 + 1), x + 3, 12);
    }
  }

  // waveform
  if (s.peaks) {
    const mid = waveTop + LAYOUT.waveH / 2;
    const amp = LAYOUT.waveH / 2 - 4;
    g.fillStyle = "#7f8cff";
    for (let x = 0; x < w; x++) {
      const a = Math.floor(xToMs(view, x) / 5);
      const b = Math.max(a + 1, Math.floor(xToMs(view, x + 1) / 5));
      let min = 1;
      let max = -1;
      for (let i = Math.max(0, a); i < Math.min(b, s.peaks.length / 2); i++) {
        if (s.peaks[i * 2]! < min) min = s.peaks[i * 2]!;
        if (s.peaks[i * 2 + 1]! > max) max = s.peaks[i * 2 + 1]!;
      }
      if (max >= min) g.fillRect(x, mid - max * amp, 1, Math.max(1, (max - min) * amp));
    }
  }
  // end of song marker
  const endX = msToX(view, s.durationMs);
  if (endX < w) {
    g.fillStyle = "rgba(255,80,80,0.12)";
    g.fillRect(endX, 0, w - endX, h);
  }

  // lanes and notes
  for (let l = 0; l < LAYOUT.lanes; l++) {
    const y = laneTop + l * LAYOUT.laneH;
    g.fillStyle = l % 2 ? "rgba(255,255,255,0.025)" : "rgba(255,255,255,0.05)";
    g.fillRect(0, y, w, LAYOUT.laneH);
  }
  for (const n of s.notes) {
    const x = msToX(view, n.t);
    const x2 = msToX(view, n.t + (n.durationMs ?? 0));
    if (x2 < -10 || x > w + 10) continue;
    const y = laneTop + n.lane * LAYOUT.laneH;
    const past = n.t + (n.durationMs ?? 0) > s.durationMs;
    g.fillStyle = past ? "#ff3b3b" : LANE_COLORS[n.lane]!;
    if (n.type === "hold") {
      g.globalAlpha = 0.45;
      g.fillRect(x, y + 14, x2 - x, LAYOUT.laneH - 28);
      g.globalAlpha = 1;
    }
    g.fillRect(x - 4, y + 6, 8, LAYOUT.laneH - 12);
  }
  if (s.hover) {
    g.strokeStyle = "rgba(255,255,255,0.5)";
    g.strokeRect(msToX(view, s.hover.ms) - 4, laneTop + s.hover.lane * LAYOUT.laneH + 6, 8, LAYOUT.laneH - 12);
  }

  // playhead
  const px = Math.round(msToX(view, s.positionMs)) + 0.5;
  g.strokeStyle = "#ffffff";
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(px, 0);
  g.lineTo(px, h);
  g.stroke();
  g.lineWidth = 1;
}
