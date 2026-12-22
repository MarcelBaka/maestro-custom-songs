import type { PlayAlong } from "../core/play-along";
import type { Cue, Dynamics, Note } from "../core/types";
import { CUE_NAMES, SIDE_NAMES } from "../core/types";
import { CANVAS_H, drawRing, DYNAMICS_LOOK, LANES, ROW_ORDER, theme } from "./waveform";

/** How long a gesture is visible before it reaches the hit line. */
export const LEAD_MS = 1600;
/** How long a circle closes before the player has to point (about a second in the game). */
export const RING_MS = 1000;

export interface Flash { lane: number; text: string; color: string; at: number }

/**
 * Game-style preview: gestures fall towards a hit line, one column per gesture (Up, Left, Right, Down).
 * An approximation to feel the map's rhythm and density — not the real Maestro presentation.
 */
export function drawPreview(canvas: HTMLCanvasElement, s: { notes: Note[]; positionMs: number; play: PlayAlong | null; flashes: Flash[]; now: number; dynamics?: Dynamics[]; cues?: Cue[] }): void {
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

  const colW = 84, total = colW * ROW_ORDER.length, left = Math.max(220, (w - total) / 2);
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
    const short: Record<number, string> = { 4: "Down-L", 5: "Down-R" };
    g.font = `bold ${lane >= 4 ? 13 : 16}px ${theme.font}`;
    g.fillText(`${LANES[lane]!.arrow} ${short[lane] ?? LANES[lane]!.name}`, cx, h - 18);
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
    const half = 20;
    if (n.accent) {
      g.strokeStyle = "#f5c518";
      g.lineWidth = 5;
      g.beginPath();
      g.roundRect(cx - 24, y - 24, 48, 48, Math.min(24, theme.canvas.noteRadius + 4));
      g.stroke();
      g.lineWidth = 1;
    }
    g.fillStyle = LANES[n.lane]!.color;
    g.beginPath();
    g.roundRect(cx - half, y - half, half * 2, half * 2, Math.min(half, theme.canvas.noteRadius + 2));
    g.fill();
    if (n.type === "hold") { g.strokeStyle = theme.bad; g.lineWidth = 3; g.stroke(); g.lineWidth = 1; }
    g.fillStyle = theme.canvas.noteText;
    g.font = `bold 22px ${theme.font}`;
    g.fillText(LANES[n.lane]!.arrow, cx, y + 8);
    if (n.accent) {
      g.fillStyle = "#f5c518";
      g.font = `bold 13px ${theme.font}`;
      g.fillText(`×${n.accent}`, cx + 30, y + 5);
    }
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
  // long lines run on their own track beside the notes, as in the game
  const trackX = left + total + 60;
  for (const d of s.dynamics ?? []) {
    const y1 = hitY - ((d.t - s.positionMs) / LEAD_MS) * (hitY - topY), y0 = hitY - ((Math.max(d.endT, d.t + 60) - s.positionMs) / LEAD_MS) * (hitY - topY);
    const bottom = Math.min(hitY, y1), top = Math.max(0, y0);
    if (bottom <= top) continue;
    g.globalAlpha = d.t <= s.positionMs ? 0.95 : 0.55;
    g.fillStyle = DYNAMICS_LOOK[d.kind].color();
    g.beginPath();
    g.roundRect(trackX - 26, top, 52, bottom - top, 6);
    g.fill();
    g.globalAlpha = 1;
  }
  // circles: the outer ring closes on the inner one; point at those musicians when they meet
  for (const c of s.cues ?? []) {
    const dt = c.t - s.positionMs;
    if (dt > RING_MS || dt < -200) continue;
    const x = left - 80, y = 130;
    drawRing(g, x, y, 14 + 40 * Math.max(0, dt / RING_MS), 14, dt <= 0 ? theme.ok : theme.text);
    g.fillStyle = theme.text;
    g.font = `600 13px ${theme.font}`;
    g.fillText(CUE_NAMES[c.instrument], x, y + 76);
  }
  // orchestra: the hold (or release, …) happening now
  const now = (s.dynamics ?? []).filter((d) => d.t <= s.positionMs && s.positionMs <= Math.max(d.endT, d.t + 400));
  now.forEach((d, i) => {
    const look = DYNAMICS_LOOK[d.kind];
    g.fillStyle = look.color();
    g.beginPath();
    g.roundRect(left + total / 2 - 110, 14 + i * 30, 220, 26, 8);
    g.fill();
    g.fillStyle = "#10131a";
    g.font = `bold 14px ${theme.font}`;
    g.fillText(`${look.label}${d.side ? ` · ${SIDE_NAMES[d.side]}` : ""}`, left + total / 2, 32 + i * 30);
  });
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
  g.fillText("Arrow keys, Z, X: conduct · Space: play/pause · Esc: back", 20, h - 18);
}
