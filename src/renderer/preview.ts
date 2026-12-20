import type { PlayAlong } from "../core/play-along";
import type { Note } from "../core/types";
import { CANVAS_H, LANES, ROW_ORDER, theme } from "./waveform";

/** How long a gesture is visible before it reaches the hit line. */
export const LEAD_MS = 1600;

export interface Flash { lane: number; text: string; color: string; at: number }

/**
 * Game-style preview: gestures fall towards a hit line, one column per gesture (Up, Left, Right, Down).
 * An approximation to feel the map's rhythm and density — not the real Maestro presentation.
 */
export function drawPreview(canvas: HTMLCanvasElement, s: { notes: Note[]; positionMs: number; play: PlayAlong | null; flashes: Flash[]; now: number }): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = CANVAS_H;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.height = `${h}px`;
  }
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bg = g.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, theme.canvas.previewTop);
  bg.addColorStop(1, theme.canvas.previewBottom);
  g.fillStyle = bg;
  g.fillRect(0, 0, w, h);

  const colW = 96, total = colW * 4, left = Math.max(220, (w - total) / 2);
  const hitY = h - 64, topY = 12;
  const colX = (lane: number) => left + ROW_ORDER.indexOf(lane) * colW + colW / 2;
  // columns
  for (const lane of ROW_ORDER) {
    const cx = colX(lane);
    g.fillStyle = LANES[lane]!.color + "12";
    g.fillRect(cx - colW / 2 + 4, 0, colW - 8, h);
  }
  // hit line and targets
  g.strokeStyle = theme.text;
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(left, hitY);
  g.lineTo(left + total, hitY);
  g.stroke();
  g.lineWidth = 1;
  for (const lane of ROW_ORDER) {
    const cx = colX(lane);
    g.strokeStyle = LANES[lane]!.color;
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(cx - 22, hitY - 22, 44, 44, 10);
    g.stroke();
    g.lineWidth = 1;
    g.fillStyle = LANES[lane]!.color;
    g.font = `bold 16px ${theme.font}`;
    g.textAlign = "center";
    g.fillText(`${LANES[lane]!.arrow} ${LANES[lane]!.name}`, cx, h - 18);
  }
  // falling gestures
  s.notes.forEach((n, i) => {
    const dt = n.t - s.positionMs;
    if (dt > LEAD_MS || dt < -250) return;
    const j = s.play?.judged.get(i);
    if (j === "perfect" || j === "good") return;
    const y = hitY - (dt / LEAD_MS) * (hitY - topY);
    const cx = colX(n.lane);
    g.globalAlpha = j === "miss" ? 0.3 : 1;
    g.fillStyle = LANES[n.lane]!.color;
    g.beginPath();
    g.roundRect(cx - 20, y - 20, 40, 40, Math.min(20, theme.canvas.noteRadius + 2));
    g.fill();
    if (n.type === "hold") { g.strokeStyle = theme.bad; g.lineWidth = 3; g.stroke(); g.lineWidth = 1; }
    g.fillStyle = theme.canvas.noteText;
    g.font = `bold 22px ${theme.font}`;
    g.fillText(LANES[n.lane]!.arrow, cx, y + 8);
    g.globalAlpha = 1;
  });
  // judgement flashes
  for (const f of s.flashes) {
    const age = s.now - f.at;
    if (age > 450) continue;
    const a = 1 - age / 450, cx = colX(f.lane);
    g.globalAlpha = a;
    g.strokeStyle = f.color;
    g.lineWidth = 3;
    g.beginPath();
    g.arc(cx, hitY, 26 + age / 12, 0, Math.PI * 2);
    g.stroke();
    g.lineWidth = 1;
    g.fillStyle = f.color;
    g.font = `bold 15px ${theme.font}`;
    g.fillText(f.text, cx, hitY - 40 - age / 20);
    g.globalAlpha = 1;
  }
  g.textAlign = "left";
  // score panel
  g.fillStyle = theme.text;
  g.font = `600 16px ${theme.font}`;
  g.fillText("Game preview", 20, 32);
  g.font = `12px ${theme.font}`;
  g.fillStyle = theme.muted;
  g.fillText("Approximation, not the real Maestro view", 20, 50);
  const p = s.play;
  const rows: Array<[string, string, string]> = [
    ["Perfect", String(p?.counts.perfect ?? 0), theme.ok],
    ["Good", String(p?.counts.good ?? 0), theme.warn],
    ["Miss", String(p?.counts.miss ?? 0), theme.bad],
    ["Wrong key", String(p?.wrong ?? 0), theme.muted],
    ["Combo", `${p?.combo ?? 0} (best ${p?.maxCombo ?? 0})`, theme.text],
    ["Accuracy", `${Math.round((p?.accuracy ?? 1) * 100)}%`, theme.text],
  ];
  rows.forEach(([k, v, c], i) => {
    g.fillStyle = theme.muted;
    g.font = `13px ${theme.font}`;
    g.fillText(k, 20, 88 + i * 24);
    g.fillStyle = c;
    g.font = `600 14px ${theme.font}`;
    g.fillText(v, 110, 88 + i * 24);
  });
  g.fillStyle = theme.muted;
  g.font = `12px ${theme.font}`;
  g.fillText("Arrow keys: conduct · Space: play/pause · Esc: back", 20, h - 18);
}
