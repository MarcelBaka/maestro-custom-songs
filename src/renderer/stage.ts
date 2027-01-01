import { cueTarget, playersAt, targetName, type EnsembleId, type Player } from "../core/ensemble";
import { sideAt } from "../core/orchestra";
import { beatLines, beatsBetween, linePhase, refKey, type EventRef } from "../core/preview-model";
import { figuresOf, type Figure } from "../core/seating";
import type { Cue, Note, SideChange } from "../core/types";
import { beatsLeft, inLoop, LINE_MARK, RING_MS, TAIL_MS, type PreviewScene } from "./preview";
import { DYNAMICS_LOOK, fitCanvas } from "./waveform";

/**
 * The song seen from the conductor's desk: the performers at their places, gestures sliding down to the white
 * line above them, long lines beside it and circles closing on the musicians. All of it is drawn here; nothing
 * is taken from the game, so the hall and the costumes only suggest what the headset shows.
 */
const FONT = `"Segoe UI", system-ui, sans-serif`;
const SERIF = `Georgia, "Times New Roman", serif`;
const EYE = 2.05;
const GOLD = "#f5c542", BLUE = "#4aa8ff", WHITE = "#ffffff";
/** Direction of each lane on the screen: Down, Left, Right, Up, Down-left, Down-right. */
const DIR: Array<[number, number]> = [[0, 1], [-1, 0], [1, 0], [0, -1], [-0.71, 0.71], [0.71, 0.71]];

const cache = new Map<EnsembleId, Figure[]>();
const figures = (id: EnsembleId): Figure[] => {
  let f = cache.get(id);
  if (!f) cache.set(id, (f = figuresOf(id)));
  return f;
};

/** Screen side of a game side (40 far left … 165 far right), pulled in so that everything stays in view. */
const angle = (side: number) => ((side - 90) * 0.42 * Math.PI) / 180;

/** Side of the track right now; around a change it glides over, and the gestures on it go along. */
function trackSide(sides: SideChange[], ms: number): number {
  const GLIDE = 300;
  const next = sides.find((x) => Math.abs(x.t - ms) < GLIDE && x.t > GLIDE);
  if (!next) return sideAt(sides, ms);
  const q = (ms - next.t + GLIDE) / (2 * GLIDE), k = q * q * (3 - 2 * q), from = sideAt(sides, next.t - 1);
  return from + (next.side - from) * k;
}

/** hitY: where gestures arrive; trackH: how far up they come from. Small views leave the decoration out. */
interface View { w: number; h: number; cx: number; hy: number; f: number; hitY: number; trackH: number; small: boolean }
const project = (v: View, right: number, ahead: number, up: number) => {
  const z = Math.max(0.35, ahead);
  return { x: v.cx + (v.f * right) / z, y: v.hy + (v.f * (EYE - up)) / z, k: v.f / z };
};

export function drawStage(canvas: HTMLCanvasElement, s: PreviewScene): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  fitCanvas(canvas, w, h);
  const g = canvas.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.textAlign = "left";
  const small = w < 620 || h < 360, tall = w < h * 1.25;
  const v: View = { w, h, cx: w / 2, hy: h * (small || tall ? 0.53 : 0.44), f: tall ? Math.min(w * 0.6, h * 0.9) : Math.min(w * 0.46, h * 1.02), hitY: h * (small || tall ? 0.6 : 0.47), trackH: h * (small || tall ? 0.57 : 0.41), small };
  drawHall(g, v);

  const beatMs = 60000 / Math.max(1, s.timing.bpm);
  const beat = (s.positionMs - s.timing.offsetMs) / beatMs;
  const side = trackSide(s.sides, s.positionMs);
  const cues = s.layers.circles ? s.cues.filter((c) => c.t - s.positionMs <= s.leadMs && c.t - s.positionMs > -TAIL_MS) : [];
  const now = cues.find((c) => c.t - s.positionMs <= RING_MS);
  const called = new Set<Player>(now ? playersAt(s.ensemble, cueTarget(s.ensemble, now.instrument)) : []);
  const everyone = figures(s.ensemble);
  if (s.layers.performers) for (const p of everyone) {
    const at = project(v, p.right, p.ahead, p.up);
    if (at.x < -at.k * 1.2 || at.x > w + at.k * 1.2) continue;
    const near = Math.abs(Math.atan2(p.right, p.ahead) - angle(side) * 1.6);
    const lit = called.has(p.player) ? 1 : near < 0.3 ? 0.74 : 0.5;
    drawPerformer(g, at.x, at.y, at.k, p, s.playing ? beat : 0, lit, s.playing);
  }
  if (!small) {
    drawDesk(g, v, s);
    drawBaton(g, v, s, beatMs);
  }
  const trackX = v.cx + Math.tan(angle(side)) * v.f;
  // the track first, then the lines beside it, then gestures and circles: nothing ever covers a gesture
  drawTrack(g, v, s, trackX);
  if (s.layers.lines) drawLines(g, v, s, trackX, beatMs);
  drawGestures(g, v, s, trackX);
  for (const c of cues) drawCue(g, v, s, c, everyone);
}

// ------------------------------------------------------------ hall

function drawHall(g: CanvasRenderingContext2D, v: View): void {
  const { w, h } = v;
  const back = project(v, 0, 15, 6.5).y, floor = project(v, 0, 15, 1.2).y;
  const wall = g.createLinearGradient(0, 0, 0, floor);
  wall.addColorStop(0, "#120a0c");
  wall.addColorStop(0.55, "#3a1f16");
  wall.addColorStop(1, "#5a3420");
  g.fillStyle = wall;
  g.fillRect(0, 0, w, floor + 2);
  // wooden panels of the stage's back wall
  for (let i = -9; i <= 9; i++) {
    const a = project(v, i * 1.7, 15, 1.2), b = project(v, i * 1.7 + 1.5, 15, 1.2);
    g.fillStyle = i % 2 ? "rgba(255,190,120,.05)" : "rgba(0,0,0,.12)";
    g.fillRect(a.x, Math.max(0, back), b.x - a.x, floor - Math.max(0, back));
    g.fillStyle = "rgba(255,205,140,.14)";
    g.fillRect(a.x, Math.max(0, back), 1, floor - Math.max(0, back));
  }
  // warm light on the wall
  const glow = g.createRadialGradient(v.cx, floor - h * 0.12, 10, v.cx, floor - h * 0.12, w * 0.42);
  glow.addColorStop(0, "rgba(255,196,120,.34)");
  glow.addColorStop(1, "rgba(255,196,120,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, w, floor);
  // stage floor and the risers, as arcs around the conductor
  const boards = g.createLinearGradient(0, floor, 0, h);
  boards.addColorStop(0, "#4a2b1a");
  boards.addColorStop(1, "#160c08");
  g.fillStyle = boards;
  g.fillRect(0, floor, w, h - floor);
  const steps: Array<[number, number]> = [[13.6, 2.4], [12.6, 1.95], [11.1, 1.5], [9.6, 1], [8, 0.7], [6.6, 0.4]];
  for (const [r, up] of steps) {
    const top: Array<[number, number]> = [], low: Array<[number, number]> = [];
    for (let a = -75; a <= 75; a += 5) {
      const t = (a * Math.PI) / 180, p = project(v, Math.sin(t) * r, Math.cos(t) * r, up), q = project(v, Math.sin(t) * r, Math.cos(t) * r, up - 0.35);
      top.push([p.x, p.y]);
      low.push([q.x, q.y]);
    }
    g.beginPath();
    top.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    low.reverse().forEach(([x, y]) => g.lineTo(x, y));
    g.closePath();
    g.fillStyle = "rgba(28,15,9,.9)";
    g.fill();
    g.strokeStyle = "rgba(255,190,120,.22)";
    g.lineWidth = 1.2;
    g.beginPath();
    top.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
    g.stroke();
  }
  if (v.small) return;
  // curtains and the gilded edge of the stage
  for (const dir of [-1, 1]) {
    const edge = dir < 0 ? 0 : w, inner = w * 0.1;
    for (let i = 0; i < 6; i++) {
      const x0 = edge - dir * (inner * i) / 6, wd = inner / 6 + 1;
      const c = g.createLinearGradient(x0, 0, x0 - dir * wd, 0);
      c.addColorStop(0, "#3c060c");
      c.addColorStop(0.5, "#8a1420");
      c.addColorStop(1, "#33050a");
      g.fillStyle = c;
      g.fillRect(dir < 0 ? x0 : x0 - wd, 0, wd, floor + (h - floor) * (0.35 - i * 0.05));
    }
  }
  g.fillStyle = "#6d1019";
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(w, 0);
  g.lineTo(w, h * 0.075);
  for (let i = 9; i >= 0; i--) g.quadraticCurveTo(((i + 0.5) * w) / 10, h * 0.13, (i * w) / 10, h * 0.075);
  g.fill();
  g.strokeStyle = "rgba(240,190,90,.75)";
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(w, h * 0.075);
  for (let i = 9; i >= 0; i--) g.quadraticCurveTo(((i + 0.5) * w) / 10, h * 0.13, (i * w) / 10, h * 0.075);
  g.stroke();
}

// ------------------------------------------------------------ performers

const SKIN = ["#e8b896", "#c98f6b", "#8a5a3c", "#f0c9ab", "#6b4430", "#d9a27e"];
const HAIR = ["#2a1c14", "#5a3a20", "#141214", "#8a6a42", "#3b2618", "#b9b2a8", "#6d2f1a"];
const DRESS = ["#5c1426", "#1f2a52", "#3a1440", "#123f3c"];
const STRINGS_HELD: Player[] = ["violin1", "violin2", "viola", "violinSolo"];
const CHOIR: Player[] = ["choirLeft", "choirCenter", "choirRight"];

function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${Math.round((n >> 16) * k)},${Math.round(((n >> 8) & 255) * k)},${Math.round((n & 255) * k)})`;
}

/** One performer; (x, y) is the floor under them and `k` the pixels per metre there. */
function drawPerformer(g: CanvasRenderingContext2D, x: number, y: number, k: number, p: Figure, beat: number, lit: number, playing: boolean): void {
  const singer = CHOIR.includes(p.player), standing = singer || ["timpani", "cymbals", "bassDrum"].includes(p.player);
  const woman = p.seed % 2 === 0, head = standing ? 1.62 : 1.24, shoulder = head - 0.24, hip = standing ? 0.85 : 0.5;
  const c = (hex: string) => shade(hex, lit);
  const X = (m: number) => x + m * k, Y = (m: number) => y - m * k;
  const sway = playing ? Math.sin(beat * Math.PI + p.seed) * 0.015 : 0;
  const stroke = playing ? Math.sin(beat * Math.PI * 2 + (p.seed % 3) * 0.25) : 0.2;
  const cloth = singer ? DRESS[p.seed % 2 === 0 ? 0 : 1]! : woman ? "#201c26" : "#15161c";
  g.lineCap = "round";
  g.lineJoin = "round";

  // big instruments that stand behind the player
  if (p.player === "piano" || p.player === "harpsichord") {
    const wood = p.player === "piano" ? "#0d0d11" : "#7a4a22";
    g.fillStyle = c(wood);
    g.beginPath();
    g.moveTo(X(-1.5), Y(0.95));
    g.bezierCurveTo(X(-1.4), Y(1.5), X(-0.5), Y(1.2), X(-0.2), Y(1.02));
    g.lineTo(X(0.75), Y(1.02));
    g.lineTo(X(0.75), Y(0.7));
    g.lineTo(X(-1.5), Y(0.7));
    g.fill();
    g.fillStyle = c("#24242b");
    for (const l of [-1.35, 0.6]) g.fillRect(X(l), Y(0.7), 0.08 * k, 0.7 * k);
    if (p.player === "piano") {
      g.fillStyle = c("#15151b");
      g.beginPath();
      g.moveTo(X(-1.45), Y(1));
      g.lineTo(X(-1.15), Y(1.95));
      g.quadraticCurveTo(X(-0.1), Y(2), X(0.45), Y(1.04));
      g.fill();
    }
  }

  // chair, legs, body
  if (!standing) {
    g.fillStyle = c("#3b2214");
    g.fillRect(X(-0.22), Y(0.92), 0.44 * k, 0.5 * k);
    g.fillStyle = c(cloth);
    g.beginPath();
    g.roundRect(X(-0.24), Y(0.56), 0.48 * k, 0.56 * k, 0.1 * k);
    g.fill();
  } else {
    g.fillStyle = c(cloth);
    g.beginPath();
    g.moveTo(X(-0.17), Y(hip));
    g.lineTo(X(0.17), Y(hip));
    g.lineTo(X(woman ? 0.27 : 0.16), Y(0));
    g.lineTo(X(woman ? -0.27 : -0.16), Y(0));
    g.fill();
  }
  const body = g.createLinearGradient(0, Y(shoulder + 0.08), 0, Y(hip));
  body.addColorStop(0, c(shade2(cloth, 1.7)));
  body.addColorStop(1, c(cloth));
  g.fillStyle = body;
  g.beginPath();
  g.moveTo(X(-0.24 + sway), Y(shoulder));
  g.quadraticCurveTo(X(sway), Y(shoulder + 0.13), X(0.24 + sway), Y(shoulder));
  g.lineTo(X(0.18), Y(hip));
  g.lineTo(X(-0.18), Y(hip));
  g.fill();
  if (!woman && !singer) {
    g.fillStyle = c("#e9e4da");
    g.beginPath();
    g.moveTo(X(-0.07 + sway), Y(shoulder + 0.05));
    g.lineTo(X(0.07 + sway), Y(shoulder + 0.05));
    g.lineTo(X(sway), Y(shoulder - 0.28));
    g.fill();
    g.fillStyle = c("#101014");
    g.fillRect(X(-0.05 + sway), Y(shoulder + 0.045), 0.1 * k, 0.035 * k);
  }
  // head
  const hx = X(sway * 1.5), hy = Y(head);
  if (woman) {
    g.fillStyle = c(HAIR[p.seed % HAIR.length]!);
    g.beginPath();
    g.ellipse(hx, hy + 0.035 * k, 0.135 * k, 0.175 * k, 0, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = c(SKIN[p.seed % SKIN.length]!);
  g.fillRect(hx - 0.04 * k, hy + 0.08 * k, 0.08 * k, 0.1 * k);
  g.beginPath();
  g.ellipse(hx, hy, 0.098 * k, 0.128 * k, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = c(HAIR[p.seed % HAIR.length]!);
  g.beginPath();
  g.ellipse(hx, hy - 0.045 * k, 0.108 * k, 0.095 * k, 0, Math.PI, Math.PI * 2);
  g.fill();
  if (k > 55) {
    g.fillStyle = c("#1b1210");
    for (const e of [-0.038, 0.038]) { g.beginPath(); g.arc(hx + e * k, hy + 0.005 * k, Math.max(0.7, 0.011 * k), 0, Math.PI * 2); g.fill(); }
  }

  const line = (pts: Array<[number, number]>, color: string, width: number) => {
    g.strokeStyle = c(color);
    g.lineWidth = Math.max(0.8, width * k);
    g.beginPath();
    pts.forEach(([a, b], i) => (i ? g.lineTo(X(a), Y(b)) : g.moveTo(X(a), Y(b))));
    g.stroke();
  };
  const arms = (l: [number, number], r: [number, number]) => {
    line([[-0.21, shoulder - 0.03], [(-0.3 + l[0]) / 2 - 0.05, (shoulder + l[1]) / 2 - 0.09], l], shade2(cloth, 1.5), 0.075);
    line([[0.21, shoulder - 0.03], [(0.3 + r[0]) / 2 + 0.05, (shoulder + r[1]) / 2 - 0.09], r], shade2(cloth, 1.5), 0.075);
    g.fillStyle = c(SKIN[p.seed % SKIN.length]!);
    for (const [a, b] of [l, r]) { g.beginPath(); g.arc(X(a), Y(b), 0.042 * k, 0, Math.PI * 2); g.fill(); }
  };
  const dot = (a: number, b: number, rx: number, ry: number, color: string, rot = 0) => {
    g.fillStyle = c(color);
    g.beginPath();
    g.ellipse(X(a), Y(b), rx * k, ry * k, rot, 0, Math.PI * 2);
    g.fill();
  };

  if (STRINGS_HELD.includes(p.player)) {
    const s = p.player === "viola" ? 1.12 : 1, bow = stroke * 0.16;
    line([[-0.13, shoulder + 0.02], [-0.5 * s, shoulder - 0.12]], "#2a160c", 0.028);
    dot(-0.16, shoulder, 0.15 * s, 0.085 * s, "#8a4418", 0.3);
    dot(-0.13, shoulder + 0.01, 0.1 * s, 0.05 * s, "#b5672c", 0.3);
    arms([-0.44 * s, shoulder - 0.1], [0.16 + bow, shoulder - 0.06 - bow * 0.4]);
    line([[0.2 + bow, shoulder - 0.09 - bow * 0.4], [-0.42 + bow, shoulder + 0.14 - bow * 0.4]], "#d9c6a0", 0.014);
  } else if (p.player === "cello" || p.player === "doubleBass") {
    const b = p.player === "doubleBass" ? 1.4 : 1, bow = stroke * 0.2;
    line([[0.02, 0.95 * b], [0.02, 1.28 * b]], "#24130a", 0.045);
    dot(0.02, 0.38 * b, 0.25 * b, 0.27 * b, "#7a3a14");
    dot(0.02, 0.74 * b, 0.19 * b, 0.2 * b, "#7a3a14");
    dot(0.02, 0.56 * b, 0.15 * b, 0.3 * b, "#a85c26");
    line([[0.02, 0.22 * b], [0.02, 1.2 * b]], "#1a0e08", 0.022);
    arms([-0.06, 1.05 * b > shoulder ? shoulder - 0.02 : 1.05 * b], [0.3 + bow, 0.55 * b]);
    line([[0.42 + bow, 0.53 * b], [-0.3 + bow, 0.6 * b]], "#d9c6a0", 0.016);
  } else if (p.player === "flute") {
    arms([-0.02, head - 0.1], [0.28, head - 0.12]);
    line([[-0.06, head - 0.05], [0.5, head - 0.11]], "#dfe5ee", 0.022);
  } else if (p.player === "oboe" || p.player === "clarinet") {
    arms([-0.05, shoulder - 0.18], [0.06, shoulder - 0.3]);
    line([[0, head - 0.07], [0.06, shoulder - 0.42]], "#0a0a0d", 0.034);
    line([[0.05, shoulder - 0.36], [0.065, shoulder - 0.44]], "#cfd6df", 0.05);
  } else if (p.player === "bassoon") {
    arms([-0.12, shoulder - 0.1], [0.12, shoulder - 0.34]);
    line([[0.2, 0.42], [-0.22, head + 0.26]], "#6b2a16", 0.06);
    line([[0, head - 0.06], [-0.1, head - 0.02]], "#d8dde6", 0.014);
  } else if (p.player === "trumpet") {
    arms([-0.06, head - 0.14], [0.08, head - 0.14]);
    line([[0, head - 0.07], [0.02, head - 0.2]], "#d8a63a", 0.03);
    dot(0.03, head - 0.24, 0.085, 0.085, "#e8b84a");
    dot(0.03, head - 0.24, 0.045, 0.045, "#6d4a12");
  } else if (p.player === "trombone") {
    const slide = playing ? (Math.sin(beat * Math.PI + p.seed) + 1) * 0.09 : 0.06;
    arms([-0.1, head - 0.14], [0.14 + slide, head - 0.3]);
    line([[0, head - 0.07], [0.34 + slide, head - 0.42]], "#d8a63a", 0.022);
    line([[-0.05, head - 0.1], [0.29 + slide, head - 0.45]], "#d8a63a", 0.022);
    dot(-0.16, head - 0.02, 0.1, 0.12, "#e8b84a", 0.5);
    dot(-0.16, head - 0.02, 0.05, 0.065, "#6d4a12", 0.5);
  } else if (p.player === "horn") {
    arms([-0.12, shoulder - 0.2], [0.2, shoulder - 0.28]);
    g.strokeStyle = c("#d8a63a");
    g.lineWidth = Math.max(1, 0.035 * k);
    g.beginPath();
    g.arc(X(0.02), Y(shoulder - 0.22), 0.13 * k, 0, Math.PI * 2);
    g.stroke();
    dot(0.22, shoulder - 0.34, 0.13, 0.13, "#e8b84a");
    dot(0.22, shoulder - 0.34, 0.07, 0.07, "#6d4a12");
    line([[0, head - 0.07], [-0.05, shoulder - 0.12]], "#d8a63a", 0.016);
  } else if (p.player === "tuba") {
    arms([-0.18, shoulder - 0.25], [0.16, shoulder - 0.25]);
    dot(0.02, shoulder - 0.3, 0.22, 0.32, "#c8952f");
    dot(0.02, shoulder - 0.3, 0.12, 0.2, "#8a6218");
    dot(0.2, head + 0.24, 0.24, 0.13, "#e8b84a", -0.2);
    dot(0.2, head + 0.25, 0.16, 0.075, "#6d4a12", -0.2);
  } else if (p.player === "saxophone") {
    arms([-0.04, shoulder - 0.2], [0.08, shoulder - 0.38]);
    line([[0, head - 0.07], [0.08, head - 0.14], [0.1, shoulder - 0.46], [0.2, shoulder - 0.5], [0.25, shoulder - 0.36]], "#d8a63a", 0.05);
    dot(0.26, shoulder - 0.32, 0.085, 0.06, "#e8b84a");
  } else if (p.player === "timpani") {
    const hit = playing ? Math.abs(Math.sin(beat * Math.PI)) * 0.16 : 0.08;
    arms([-0.28, 1.08 + hit], [0.28, 1.24 - hit]);
    line([[-0.28, 1.08 + hit], [-0.42, 0.93 + hit * 1.3]], "#e0cfa5", 0.018);
    line([[0.28, 1.24 - hit], [0.42, 1.13 - hit * 1.3]], "#e0cfa5", 0.018);
    for (const a of [-0.62, 0, 0.62]) {
      g.fillStyle = c("#b5692f");
      g.beginPath();
      g.moveTo(X(a - 0.31), Y(0.84));
      g.quadraticCurveTo(X(a), Y(0.06), X(a + 0.31), Y(0.84));
      g.fill();
      dot(a, 0.85, 0.32, 0.085, "#efe6d2");
    }
  } else if (p.player === "cymbals") {
    const open = playing && called(beat) ? 0.1 : 0.24;
    arms([-open, 1.18], [open, 1.18]);
    dot(-open, 1.18, 0.05, 0.2, "#e3b548", 0.15);
    dot(open, 1.18, 0.05, 0.2, "#e3b548", -0.15);
  } else if (p.player === "bassDrum") {
    arms([-0.3, 1.0], [0.42, 1.02]);
    dot(0.1, 0.68, 0.44, 0.46, "#7a2418");
    dot(0.1, 0.68, 0.39, 0.41, "#efe6d2");
  } else if (p.player === "drums") {
    const hit = playing ? Math.abs(Math.sin(beat * Math.PI * 2)) * 0.12 : 0.05;
    arms([-0.24, 0.92 + hit], [0.26, 1.0 - hit * 0.7]);
    dot(0, 0.32, 0.34, 0.34, "#8a1f28");
    dot(0, 0.32, 0.29, 0.29, "#efe6d2");
    for (const a of [-0.42, 0.42]) { dot(a, 0.62, 0.2, 0.11, "#8a1f28"); dot(a, 0.67, 0.2, 0.06, "#efe6d2"); }
    dot(-0.72, 1.12, 0.28, 0.045, "#e3b548", -0.15);
    dot(0.74, 1.16, 0.28, 0.045, "#e3b548", 0.15);
    line([[-0.24, 0.92 + hit], [-0.44, 0.74 + hit * 1.4]], "#e0cfa5", 0.016);
    line([[0.26, 1.0 - hit * 0.7], [0.46, 0.8 - hit * 0.7]], "#e0cfa5", 0.016);
  } else if (p.player === "piano" || p.player === "harpsichord") {
    const m = stroke * 0.05;
    arms([-0.24 + m, 0.82], [0.24 - m, 0.82]);
    g.fillStyle = c(p.player === "piano" ? "#0d0d11" : "#7a4a22");
    g.fillRect(X(-0.72), Y(0.78), 1.44 * k, 0.16 * k);
    g.fillStyle = c("#f3efe6");
    g.fillRect(X(-0.66), Y(0.805), 1.32 * k, 0.035 * k);
  } else if (singer) {
    arms([-0.13, shoulder - 0.3], [0.13, shoulder - 0.3]);
    g.fillStyle = c("#16161b");
    g.fillRect(X(-0.17), Y(shoulder - 0.2), 0.34 * k, 0.2 * k);
    g.fillStyle = c("#f3efe6");
    g.fillRect(X(-0.155), Y(shoulder - 0.2), 0.31 * k, 0.025 * k);
    const mouth = playing ? 0.012 + Math.abs(Math.sin(beat * Math.PI * 0.5 + (p.seed % 4) * 0.12)) * 0.026 : 0.008;
    g.fillStyle = c("#5a1518");
    g.beginPath();
    g.ellipse(hx, hy + 0.062 * k, 0.024 * k, mouth * k, 0, 0, Math.PI * 2);
    g.fill();
  }
}
/** The cymbals close on the first beat of a bar. */
const called = (beat: number) => ((beat % 4) + 4) % 4 < 0.5;
const shade2 = (hex: string, k: number): string => {
  const n = parseInt(hex.slice(1), 16), up = (x: number) => Math.min(255, Math.round(x * k + 6)).toString(16).padStart(2, "0");
  return `#${up(n >> 16)}${up((n >> 8) & 255)}${up(n & 255)}`;
};

// ------------------------------------------------------------ gestures, lines, circles

/** Point on a track that runs from far away (q = 1) down to its white line (q = 0). */
function onTrack(v: View, x: number, q: number) {
  return { x: x + (v.cx - x) * q * 0.12, y: v.hitY - v.trackH * q, k: 1 - 0.55 * q };
}
const half = (v: View) => Math.max(44, Math.min(96, v.w * (v.small ? 0.115 : 0.085)));
const markSize = (v: View) => Math.max(12, Math.min(20, Math.min(v.h * 0.038, v.w * 0.04)));

function drawTrack(g: CanvasRenderingContext2D, v: View, s: PreviewScene, x: number): void {
  const a = onTrack(v, x, 0), b = onTrack(v, x, 1), W = half(v);
  const dark = g.createLinearGradient(0, b.y, 0, a.y);
  dark.addColorStop(0, "rgba(0,0,0,.25)");
  dark.addColorStop(0.35, "rgba(0,0,0,.74)");
  dark.addColorStop(1, "rgba(0,0,0,.86)");
  g.fillStyle = dark;
  g.beginPath();
  g.moveTo(b.x - W * b.k, b.y);
  g.lineTo(b.x + W * b.k, b.y);
  g.lineTo(a.x + W, a.y);
  g.lineTo(a.x - W, a.y);
  g.fill();
  // the beats of the grid: a bar's first beat is stronger and carries its number
  if (s.layers.beats) for (const l of beatLines(s.timing, s.positionMs, s.positionMs + s.leadMs)) {
    const p = onTrack(v, x, (l.t - s.positionMs) / s.leadMs), wd = W * p.k;
    g.strokeStyle = l.bar ? "rgba(255,255,255,.5)" : "rgba(255,255,255,.18)";
    g.lineWidth = l.bar ? 1.5 : 1;
    g.beginPath();
    g.moveTo(p.x - wd, p.y);
    g.lineTo(p.x + wd, p.y);
    g.stroke();
    if (!l.bar) continue;
    g.fillStyle = "rgba(255,255,255,.75)";
    g.font = `600 10px ${FONT}`;
    g.fillText(String(l.bar), p.x + wd + 4, p.y + 3);
  }
  if (s.loop && s.loop.toMs <= s.positionMs + s.leadMs) {
    const p = onTrack(v, x, Math.max(0, (s.loop.toMs - s.positionMs) / s.leadMs));
    g.strokeStyle = "#9aa5ff";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(p.x - W * p.k, p.y);
    g.lineTo(p.x + W * p.k, p.y);
    g.stroke();
    note(g, p.x + W * p.k + 5, p.y - 2, "⟲ A", "#b9c1ff");
  }
  // the white line glows when a gesture arrives (or is made, while conducting)
  let glow = 0, color = WHITE;
  if (!s.judged) {
    for (const n of beatsBetween(s.beats, s.positionMs - 220, s.positionMs)) { glow = Math.max(glow, 1 - (s.positionMs - n.t) / 220); color = n.marks.length > 1 ? GOLD : WHITE; }
  } else for (const f of s.flashes) { const d = (s.now - f.at) / 450; if (d < 1 && 1 - d > glow) { glow = 1 - d; color = f.color; } }
  g.save();
  g.shadowColor = color;
  g.shadowBlur = 8 + 26 * glow;
  g.strokeStyle = color;
  g.lineWidth = 3 + 2.5 * glow;
  g.beginPath();
  g.moveTo(a.x - W * (1 + 0.08 * glow), a.y);
  g.lineTo(a.x + W * (1 + 0.08 * glow), a.y);
  g.stroke();
  g.restore();
  for (const f of s.judged ? s.flashes : []) {
    const d = (s.now - f.at) / 450;
    if (d >= 1) continue;
    g.globalAlpha = 1 - d;
    g.fillStyle = f.color;
    g.font = `700 13px ${FONT}`;
    g.textAlign = "center";
    g.fillText(f.text, a.x, a.y + 20 + d * 8);
    g.textAlign = "left";
    g.globalAlpha = 1;
  }
}

function drawGestures(g: CanvasRenderingContext2D, v: View, s: PreviewScene, trackX: number): void {
  const R = markSize(v), W = half(v);
  for (const b of beatsBetween(s.beats, s.positionMs - TAIL_MS, s.positionMs + s.leadMs).reverse()) {
    const dt = b.t - s.positionMs, p = onTrack(v, trackX, Math.max(-0.06, dt / s.leadMs));
    // dense places are drawn smaller instead of on top of each other
    const room = ((b.gapMs / s.leadMs) * v.trackH) / (2.05 * R);
    const n = b.marks.length, size = R * p.k * Math.max(0.42, Math.min(1, room)) * (n > 2 ? 0.84 : 1);
    const step = Math.min(size * 2.35, (W * p.k * 1.9) / n);
    b.marks.forEach((m, i) => {
      const j = s.judged?.(m);
      if (j === "perfect" || j === "good" || (!s.judged && dt < 0 && dt < -90)) return;
      const key = refKey({ kind: "note", t: m.t, lane: m.lane }), x = p.x + (i - (n - 1) / 2) * step, y = p.y - size * 0.9;
      g.globalAlpha = Math.min(1, (1 - dt / s.leadMs) * 4) * (dt < 0 && !s.judged ? 1 + dt / 90 : 1) * inLoop(s, b.t);
      drawGesture(g, x, y, size, m, j === "miss");
      g.globalAlpha = 1;
      if (s.selected(key) || s.hover === key) ring(g, x, y, size * 1.5, s.selected(key));
      s.hits.add({ kind: "note", t: m.t, lane: m.lane }, x, y, step, Math.max(16, size * 2.3));
    });
    if (b.notes.some((m) => m.type === "hold")) note(g, p.x + W * p.k + 6, p.y - size * 0.6, "hold note: not in Maestro", "#ff8d98");
  }
}

/** Selected (dashed, as on the timeline) or under the pointer. */
function ring(g: CanvasRenderingContext2D, x: number, y: number, r: number, selected: boolean): void {
  g.strokeStyle = WHITE;
  g.lineWidth = selected ? 2 : 1;
  if (selected) g.setLineDash([4, 3]);
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.stroke();
  g.setLineDash([]);
  g.lineWidth = 1;
}

function note(g: CanvasRenderingContext2D, x: number, y: number, text: string, color: string, align: CanvasTextAlign = "left"): void {
  g.save();
  g.font = `600 11px ${FONT}`;
  g.textAlign = align;
  // never cut off at the edge of the picture
  const w = g.measureText(text).width, edge = g.canvas.clientWidth - 6;
  x = align === "center" ? Math.max(6 + w / 2, Math.min(edge - w / 2, x)) : Math.max(6, Math.min(edge - w, x));
  g.shadowColor = "rgba(0,0,0,.95)";
  g.shadowBlur = 4;
  g.fillStyle = color;
  g.fillText(text, x, y);
  g.fillText(text, x, y);
  g.restore();
}

function drawGesture(g: CanvasRenderingContext2D, x: number, y: number, r: number, n: Note, missed: boolean): void {
  const [dx, dy] = DIR[n.lane]!, color = missed || n.type === "hold" ? "#ff3b4e" : n.accent ? GOLD : n.low ? BLUE : WHITE;
  const at = (a: number, b: number): [number, number] => [x + dx * a - dy * b, y + dy * a + dx * b];
  g.save();
  g.shadowColor = color;
  g.shadowBlur = 7;
  g.beginPath();
  g.moveTo(...at(r, 0));
  g.lineTo(...at(-r * 0.62, r * 1.02));
  g.lineTo(...at(-r * 0.62, -r * 1.02));
  g.closePath();
  g.fillStyle = missed ? "rgba(255,59,78,.5)" : n.accent ? "rgba(245,197,66,.5)" : n.low ? "rgba(74,168,255,.45)" : "rgba(255,255,255,.26)";
  g.fill();
  g.strokeStyle = color;
  g.lineWidth = Math.max(1.5, r * 0.2);
  g.lineJoin = "round";
  g.stroke();
  // low gestures also carry a bar under them: colour is not the only sign
  if (n.low) g.fillRect(x - r, y + r * 1.25, r * 2, 2);
  g.restore();
}

/**
 * Long lines: a beam on its own track, always beside the gestures. A line on the notes' own side is moved off
 * them here (the checks warn about it). Yellow holds the hand up, blue low; louder opens up, quieter closes.
 */
function drawLines(g: CanvasRenderingContext2D, v: View, s: PreviewScene, trackX: number, beatMs: number): void {
  const W = half(v) * 0.56;
  for (const d of s.dynamics) {
    const end = Math.max(d.endT, d.t + 150), phase = linePhase(d, s.positionMs);
    if (d.t - s.positionMs > s.leadMs || phase === "done") continue;
    const x = lineX(v, d.side ?? sideAt(s.sides, d.t), trackX, W);
    const q0 = Math.max(0, (d.t - s.positionMs) / s.leadMs), q1 = Math.min(1, (end - s.positionMs) / s.leadMs);
    const a = onTrack(v, x, q0), b = onTrack(v, x, q1), look = DYNAMICS_LOOK[d.kind], color = look.color(), running = phase === "running";
    const wa = W * a.k * (d.kind === "crescendo" ? 0.5 : 1), wb = W * b.k * (d.kind === "decrescendo" ? 0.5 : 1);
    g.save();
    g.globalAlpha = (running ? 0.86 : 0.5) * inLoop(s, d.t);
    g.shadowColor = color;
    g.shadowBlur = running ? 18 : 0;
    g.fillStyle = color;
    g.beginPath();
    g.moveTo(b.x - wb, b.y);
    g.lineTo(b.x + wb, b.y);
    g.lineTo(a.x + wa, a.y);
    g.lineTo(a.x - wa, a.y);
    g.fill();
    g.restore();
    // start and end are bright edges; the end carries a small mark as soon as it is in view
    g.strokeStyle = WHITE;
    g.lineWidth = running ? 3 : 2;
    g.beginPath();
    g.moveTo(a.x - wa, a.y);
    g.lineTo(a.x + wa, a.y);
    if (q1 < 1 && d.endT > d.t) { g.moveTo(b.x - wb, b.y); g.lineTo(b.x + wb, b.y); }
    g.stroke();
    g.lineWidth = 1;
    // the end is only named when nothing else starts there (a release often does, and says so itself)
    const followed = s.dynamics.some((o) => o !== d && Math.abs(o.t - d.endT) < 60);
    if (q1 < 1 && d.endT > d.t && a.y - b.y > 34 && !followed) note(g, b.x, b.y - 5, "end", WHITE, "center");
    if (a.y - b.y > 18) {
      g.fillStyle = "#10131a";
      g.font = `700 ${Math.round(13 * a.k + 2)}px ${FONT}`;
      g.textAlign = "center";
      g.fillText(LINE_MARK[d.kind], a.x, a.y - 6);
      g.textAlign = "left";
    }
    // under the white line while it runs; above its far edge while it is still coming, clear of the line before it
    if (!running && d.endT <= d.t) note(g, a.x, b.y - 5, look.short, WHITE, "center");
    else note(g, a.x, a.y + (running ? 16 : 13), running ? `${look.short}${d.endT > d.t ? beatsLeft(d.endT - s.positionMs, beatMs) : ""}` : look.short, running ? WHITE : "rgba(255,255,255,.8)", "center");
    const ref: EventRef = { kind: "line", t: d.t, what: d.kind }, key = refKey(ref);
    if (s.selected(key) || s.hover === key) {
      g.strokeStyle = WHITE;
      if (s.selected(key)) g.setLineDash([5, 4]);
      g.strokeRect(a.x - W * a.k - 5, b.y - 5, W * a.k * 2 + 10, a.y - b.y + 10);
      g.setLineDash([]);
    }
    s.hits.add(ref, a.x, (a.y + b.y) / 2, W * a.k * 2, Math.max(14, a.y - b.y));
  }
}

/** Where a line's track stands: at its side, but never on the gestures and never outside the picture. */
function lineX(v: View, side: number, trackX: number, W: number): number {
  const min = half(v) + W + 10;
  let x = v.cx + Math.tan(angle(side)) * v.f;
  if (Math.abs(x - trackX) < min) x = trackX + (x <= trackX ? -min : min);
  if (x < W + 6) x = Math.max(W + 6, trackX - min) > trackX - min ? trackX + min : x;
  if (x > v.w - W - 6) x = trackX - min;
  return x;
}

/** Circles over the musicians they call: small while they are still coming, closing in the last second. */
function drawCue(g: CanvasRenderingContext2D, v: View, s: PreviewScene, cue: Cue, everyone: Figure[]): void {
  const target = cueTarget(s.ensemble, cue.instrument), who = new Set<Player>(playersAt(s.ensemble, target));
  // over the middle of those musicians who are in view
  const all = everyone.filter((p) => who.has(p.player)).map((p) => project(v, p.right, p.ahead, p.up + (CHOIR.includes(p.player) ? 1.5 : 1.15)));
  const m = v.small ? 34 : 60, seen = all.filter((p) => p.x > m && p.x < v.w - m && p.y < v.h * 0.85);
  const at = (seen.length ? seen : all).map((p) => ({ x: Math.max(m, Math.min(v.w - m, p.x)), y: Math.min(v.h * 0.84, p.y) }));
  const r = Math.max(13, v.h * 0.042);
  const x = at.length ? at.reduce((a, p) => a + p.x, 0) / at.length : v.cx, y = Math.max(v.hitY + r + 22, at.length ? at.reduce((a, p) => a + p.y, 0) / at.length : v.h * 0.6);
  const dt = cue.t - s.positionMs, done = dt <= 0, near = dt <= RING_MS, left = Math.max(0, dt / RING_MS);
  const ref: EventRef = { kind: "circle", t: cue.t }, key = refKey(ref);
  g.save();
  g.shadowColor = "rgba(0,0,0,.9)";
  g.shadowBlur = 8;
  g.strokeStyle = WHITE;
  g.lineWidth = near ? 3 : 1.5;
  g.globalAlpha = done ? Math.max(0, 1 + dt / TAIL_MS) : near ? inLoop(s, cue.t) : 0.45 * inLoop(s, cue.t);
  g.beginPath();
  g.arc(x, y, near ? r * (done ? 1 - dt / 500 : 1) : r * 0.6, 0, Math.PI * 2);
  g.stroke();
  if (done) { g.fillStyle = "rgba(255,255,255,.35)"; g.fill(); }
  else if (near) {
    g.lineWidth = 4;
    g.globalAlpha = 0.95 - left * 0.4;
    g.beginPath();
    g.arc(x, y, r * (1 + 2 * left), 0, Math.PI * 2);
    g.stroke();
  }
  g.restore();
  if (!done) note(g, x, y + (near ? r * (1 + 2 * left) : r * 0.6) + 14, `${near ? "Point: " : ""}${targetName(target)}`, near ? GOLD : "rgba(255,255,255,.75)", "center");
  if (s.selected(key) || s.hover === key) ring(g, x, y, r * 1.6, s.selected(key));
  s.hits.add(ref, x, y, r * 2.6, r * 2.6);
}

// ------------------------------------------------------------ the conductor

function drawDesk(g: CanvasRenderingContext2D, v: View, s: PreviewScene): void {
  const { w, h, cx } = v, W = Math.min(210, w * 0.19), top = h * 0.87;
  g.fillStyle = "#4a1016";
  g.beginPath();
  g.moveTo(cx - W * 1.16, h);
  g.lineTo(cx - W * 1.06, top - 6);
  g.lineTo(cx + W * 1.06, top - 6);
  g.lineTo(cx + W * 1.16, h);
  g.fill();
  for (const d of [-1, 1]) {
    const page = g.createLinearGradient(cx, 0, cx + d * W, 0);
    page.addColorStop(0, "#a98a5c");
    page.addColorStop(0.16, "#e9d3a6");
    page.addColorStop(1, "#cdb083");
    g.fillStyle = page;
    g.beginPath();
    g.moveTo(cx, top + 4);
    g.quadraticCurveTo(cx + d * W * 0.4, top - 10, cx + d * W, top + 3);
    g.lineTo(cx + d * W * 1.08, h);
    g.lineTo(cx, h);
    g.fill();
    g.strokeStyle = "rgba(60,36,16,.55)";
    g.lineWidth = 0.8;
    for (let sys = 0; sys < 2; sys++) for (let i = 0; i < 5; i++) {
      const y = top + 30 + sys * 24 + i * 3.4;
      if (y > h) break;
      g.beginPath();
      g.moveTo(cx + d * W * 0.1, y);
      g.lineTo(cx + d * W * 0.95, y);
      g.stroke();
    }
  }
  g.fillStyle = "#3a2412";
  g.textAlign = "center";
  g.font = `600 ${Math.min(13, W / 14)}px ${SERIF}`;
  g.fillText(s.title || "Untitled song", cx + W * 0.52, top + 13, W * 0.85);
  g.font = `italic ${Math.min(10.5, W / 17)}px ${SERIF}`;
  g.fillText(s.artist, cx + W * 0.52, top + 24, W * 0.8);
  // the two boxes on the desk: how well it goes, and points
  const box = (x: number) => {
    g.fillStyle = "#5a3a20";
    g.beginPath();
    g.roundRect(x - 58, top - 44, 116, 36, 4);
    g.fill();
    g.fillStyle = "#e7e2d6";
    g.fillRect(x - 60, top - 47, 120, 5);
    g.fillStyle = "#0d0a08";
    g.beginPath();
    g.roundRect(x - 50, top - 38, 100, 24, 4);
    g.fill();
  };
  const c = s.counts, n = c ? c.perfect + c.good + c.miss : 0;
  const good = !c || !n ? 0.8 : (c.perfect + c.good * 0.6) / n;
  box(cx - W * 0.62);
  const bar = g.createLinearGradient(cx - W * 0.62 - 46, 0, cx - W * 0.62 + 46, 0);
  bar.addColorStop(0, "#d9414c");
  bar.addColorStop(0.5, "#e9c04a");
  bar.addColorStop(1, "#4fc97e");
  g.fillStyle = bar;
  g.beginPath();
  g.roundRect(cx - W * 0.62 - 46, top - 33, 92, 14, 7);
  g.fill();
  g.fillStyle = WHITE;
  g.fillRect(cx - W * 0.62 - 46 + 90 * good, top - 37, 3, 22);
  box(cx + W * 0.62);
  g.fillStyle = WHITE;
  g.font = `700 16px ${SERIF}`;
  g.fillText(c ? String(c.perfect * 100 + c.good * 50) : "♪", cx + W * 0.62, top - 20);
  g.textAlign = "left";
}

/** Where the baton is: on the way from the last gesture to the next one. */
function drawBaton(g: CanvasRenderingContext2D, v: View, s: PreviewScene, beatMs: number): void {
  let last: Note | undefined, next: Note | undefined;
  for (const b of beatsBetween(s.beats, s.positionMs - 4000, s.positionMs + 4000)) { if (b.t <= s.positionMs) last = b.notes[0]; else { next = b.notes[0]; break; } }
  const R = v.h * 0.085, at = (n?: Note): [number, number] => (n ? [DIR[n.lane]![0] * R, DIR[n.lane]![1] * R] : [0, 0]);
  const a = at(last), b = at(next);
  let q = 0;
  if (next) { const span = Math.min(next.t - (last?.t ?? next.t - beatMs), beatMs * 2); q = Math.max(0, Math.min(1, 1 - (next.t - s.positionMs) / span)); }
  q = q * q * (3 - 2 * q);
  const cx = v.cx + Math.min(v.w * 0.24, 330), cy = v.h * 0.66;
  const tx = cx + a[0] + (b[0] - a[0]) * q, ty = cy + a[1] + (b[1] - a[1]) * q - Math.sin(q * Math.PI) * R * 0.35;
  const hx = cx + 86 + (tx - cx) * 0.45, hy = v.h * 0.92 + (ty - cy) * 0.35;
  // sleeve and hand
  g.strokeStyle = "#17151b";
  g.lineCap = "round";
  g.lineWidth = v.h * 0.09;
  g.beginPath();
  g.moveTo(hx + 66, v.h + 40);
  g.lineTo(hx + 18, hy + 34);
  g.stroke();
  g.strokeStyle = "#efeae0";
  g.lineWidth = v.h * 0.07;
  g.beginPath();
  g.moveTo(hx + 16, hy + 31);
  g.lineTo(hx + 13, hy + 26);
  g.stroke();
  g.fillStyle = "#d9a27e";
  g.beginPath();
  g.ellipse(hx + 4, hy + 8, v.h * 0.033, v.h * 0.042, -0.4, 0, Math.PI * 2);
  g.fill();
  g.save();
  g.shadowColor = "#ff9a3c";
  g.shadowBlur = 16;
  g.strokeStyle = "#ffd9a0";
  g.lineWidth = 4;
  g.beginPath();
  g.moveTo(hx, hy + 6);
  g.lineTo(tx, ty);
  g.stroke();
  g.restore();
}
