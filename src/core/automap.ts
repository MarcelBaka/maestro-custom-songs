/**
 * Automatic note placement from audio ("auto-map"). Pure functions over mono samples, so they run in the
 * renderer on the decoded AudioBuffer and in unit tests on synthetic signals.
 *
 * 1. analyzeOnsets: spectral flux per ~11 ms frame (how much new sound starts), overall and in four
 *    frequency bands (low, low-mid, high-mid, high).
 * 2. estimateTempo: the tempo on whose beats the attacks of the whole song gather best, and the time of the first
 *    beat; it also says when the result is uncertain.
 * 3. autoMap: flux peaks become notes snapped to the beat grid, thinned to the chosen density; the band with
 *    the most new energy picks the lane (low → Down, low-mid → Left, high-mid → Right, high → Up).
 *    Longer stretches without clear attacks (soft intros, sustained strings) get a steady pulse, so the
 *    player is not left waiting while the music plays.
 * 4. autoElements: long lines (yellow in loud stretches, blue in quiet ones) and circles on strong bar starts,
 *    placed by the rules of the game's own charts (see orchestra.ts).
 * The result is a starting point to edit, not a finished map.
 */
import { sortNotes } from "./project";
import { lineSideFor, sideAt } from "./orchestra";
import type { Cue, CueInstrument, Dynamics, Note, SideChange, Timing } from "./types";

export interface OnsetAnalysis {
  /** Milliseconds between frames. */
  hopMs: number;
  /** Offset of a frame's window centre from its start, in ms (frame f is centred at f * hopMs + centerMs). */
  centerMs: number;
  /** Onset strength per frame (half-wave rectified spectral flux), normalized to 0..1. */
  flux: Float32Array;
  /** Flux per frame in the four lane bands, frame-major: bands[frame * 4 + band]. */
  bands: Float32Array;
  /** Loudness (RMS) per frame, normalized to 0..1. */
  level: Float32Array;
}

export type Density = "easy" | "normal" | "hard";
/** Grid subdivision per beat and the maximum average notes per second for each density. */
export const DENSITY: Record<Density, { perBeat: number; perSecond: number }> = {
  easy: { perBeat: 1, perSecond: 1.2 },
  normal: { perBeat: 2, perSecond: 2.2 },
  hard: { perBeat: 4, perSecond: 3.6 },
};
/** Band upper edges in Hz; the last band is open-ended. Lane for each band: Down, Left, Right, Up. */
const BAND_EDGES = [200, 800, 3000];
const BAND_LANE = [0, 1, 2, 3];

const FFT_SIZE = 1024;

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci, ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr; im[b] = im[a]! - ti;
        re[a] = re[a]! + tr; im[a] = im[a]! + ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

/** Mixes the channels of a decoded buffer down to mono. */
export function mixToMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0]!;
  const out = new Float32Array(channels[0]!.length);
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i]! += ch[i]! / channels.length;
  return out;
}

export function analyzeOnsets(samples: Float32Array, sampleRate: number): OnsetAnalysis {
  const hop = FFT_SIZE / 4;
  const frames = Math.max(0, Math.floor((samples.length - FFT_SIZE) / hop) + 1);
  const half = FFT_SIZE / 2;
  const window = new Float64Array(FFT_SIZE).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  const bandOf = new Uint8Array(half).map((_, k) => {
    const hz = (k * sampleRate) / FFT_SIZE;
    const b = BAND_EDGES.findIndex((e) => hz < e);
    return b < 0 ? BAND_EDGES.length : b;
  });
  const binsPerBand = [0, 0, 0, 0];
  for (let k = 1; k < half; k++) binsPerBand[bandOf[k]!]!++;
  const flux = new Float32Array(frames);
  const bands = new Float32Array(frames * 4);
  const level = new Float32Array(frames);
  let prev = new Float64Array(half);
  const re = new Float64Array(FFT_SIZE), im = new Float64Array(FFT_SIZE);
  for (let f = 0; f < frames; f++) {
    const start = f * hop;
    for (let i = 0; i < FFT_SIZE; i++) { const x = samples[start + i]!; level[f]! += x * x; re[i] = x * window[i]!; im[i] = 0; }
    level[f] = Math.sqrt(level[f]! / FFT_SIZE);
    fft(re, im);
    const mag = new Float64Array(half);
    let total = 0;
    for (let k = 1; k < half; k++) {
      mag[k] = Math.log1p(10 * Math.hypot(re[k]!, im[k]!)); // log compression: quiet and loud attacks both count
      const d = mag[k]! - prev[k]!;
      if (d > 0) { total += d; bands[f * 4 + bandOf[k]!]! += d / Math.max(1, binsPerBand[bandOf[k]!]!); } // per-bin average: bands are compared fairly
    }
    flux[f] = f === 0 ? 0 : total; // the first frame has nothing to compare with
    if (f === 0) bands.fill(0, 0, 4);
    prev = mag;
  }
  let max = 0;
  for (const v of flux) max = Math.max(max, v);
  if (max > 0) for (let f = 0; f < frames; f++) flux[f]! /= max;
  const loudest = level.reduce((m, v) => Math.max(m, v), 0);
  if (loudest > 0) for (let f = 0; f < frames; f++) level[f]! /= loudest;
  return { hopMs: (hop / sampleRate) * 1000, centerMs: (FFT_SIZE / 2 / sampleRate) * 1000, flux, bands, level };
}

export interface Peak { ms: number; strength: number; frame: number }

/** Local maxima of the flux that stand out from their neighbourhood (adaptive threshold). */
export function pickPeaks(a: OnsetAnalysis): Peak[] {
  const near = Math.max(1, Math.round(45 / a.hopMs)), wide = Math.max(2, Math.round(160 / a.hopMs));
  const peaks: Peak[] = [];
  for (let f = 0; f < a.flux.length; f++) {
    const v = a.flux[f]!;
    if (v < 0.06) continue;
    let isMax = true;
    for (let j = Math.max(0, f - near); j <= Math.min(a.flux.length - 1, f + near) && isMax; j++) if (a.flux[j]! > v || (a.flux[j] === v && j < f)) isMax = false;
    if (!isMax) continue;
    let sum = 0, count = 0;
    for (let j = Math.max(0, f - wide); j <= Math.min(a.flux.length - 1, f + wide); j++) { sum += a.flux[j]!; count++; }
    if (v > (sum / count) * 1.4 + 0.03) {
      // parabolic interpolation between the neighbouring frames: sub-frame timing
      const l = a.flux[f - 1] ?? v, r = a.flux[f + 1] ?? v, den = l - 2 * v + r;
      const delta = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0;
      peaks.push({ ms: (f + delta) * a.hopMs + a.centerMs, strength: v, frame: f });
    }
  }
  // onsets closer than 90 ms are one event (attack plus release, or a flam): keep the stronger
  const merged: Peak[] = [];
  for (const p of peaks) {
    const prev = merged[merged.length - 1];
    if (prev && p.ms - prev.ms < 90) { if (p.strength > prev.strength) merged[merged.length - 1] = p; }
    else merged.push(p);
  }
  return merged;
}

export interface TempoEstimate {
  bpm: number;
  /** Time of the first beat, 0 to one beat. */
  offsetMs: number;
  /** False when another tempo fits almost as well or no steady pulse was found: the user should check it. */
  certain: boolean;
}

const MIN_BPM = 70, MAX_BPM = 180;
/** Parts of a beat in which the onset strength is averaged. */
const PHASES = 48;

/** Onset strength for the tempo: audible frames only, with their times. */
interface Pulse { ms: Float64Array; value: Float64Array }

/** Mean of x within ±r frames. */
function movingMean(x: ArrayLike<number>, r: number): Float64Array {
  const n = x.length, sum = new Float64Array(n + 1), out = new Float64Array(n);
  for (let i = 0; i < n; i++) sum[i + 1] = sum[i]! + x[i]!;
  for (let i = 0; i < n; i++) {
    const from = Math.max(0, i - r), to = Math.min(n, i + r + 1);
    out[i] = (sum[to]! - sum[from]!) / (to - from);
  }
  return out;
}

/**
 * What the tempo is measured on. Soft attacks barely rise above the constant flux of sustained sound, so each band
 * keeps only what exceeds its own average around that moment, and counts the same as the other bands (a
 * noisy band cannot drown the one that carries the pulse). Quiet parts are left out: they add noise, not beats.
 */
function pulseOf(a: OnsetAnalysis): Pulse {
  const group = Math.max(1, Math.round(10 / a.hopMs)), stepMs = group * a.hopMs; // about 10 ms is enough, and faster
  const n = Math.floor(a.flux.length / group);
  const level = new Float64Array(n);
  for (let i = 0; i < n * group; i++) level[Math.floor(i / group)]! += a.level[i]! / group;
  const loud = movingMean(level, Math.round(1000 / stepMs));
  const typical = [...loud].sort((x, y) => x - y)[Math.floor(n * 0.6)] ?? 0;
  const kept: number[] = [];
  for (let i = 0; i < n; i++) if (loud[i]! >= typical * 0.4) kept.push(i);
  const value = new Float64Array(kept.length);
  for (let b = 0; b < 4; b++) {
    const x = new Float64Array(n);
    for (let i = 0; i < n * group; i++) x[Math.floor(i / group)]! += a.bands[i * 4 + b]!;
    const near = movingMean(x, 1), wide = movingMean(x, Math.round(200 / stepMs));
    const rise = kept.map((i) => Math.max(0, near[i]! - wide[i]!));
    const rms = Math.sqrt(rise.reduce((t, v) => t + v * v, 0) / Math.max(1, rise.length));
    if (rms > 0) for (let i = 0; i < rise.length; i++) value[i]! += rise[i]! / rms;
  }
  return { ms: Float64Array.from(kept, (i) => (i * group + (group - 1) / 2) * a.hopMs + a.centerMs), value };
}

/** Lays the sound over one period and averages it there: attacks that come back every period add up, others do not. */
function fold(p: Pulse, periodMs: number): (phase: number) => number {
  const sum = new Float64Array(PHASES + 1), count = new Float64Array(PHASES + 1);
  const perMs = PHASES / periodMs;
  for (let i = 0; i < p.ms.length; i++) {
    const x = p.ms[i]! * perMs, whole = Math.floor(x), k = whole % PHASES, f = x - whole, v = p.value[i]!;
    sum[k]! += v * (1 - f); count[k]! += 1 - f;
    sum[k + 1]! += v * f; count[k + 1]! += f;
  }
  sum[0]! += sum[PHASES]!; count[0]! += count[PHASES]!;
  let mean = 0;
  for (let k = 0; k < PHASES; k++) { if (count[k]! > 0) sum[k]! /= count[k]!; mean += sum[k]! / PHASES; }
  return (k) => (sum[(k + PHASES - 1) % PHASES]! + 2 * sum[k % PHASES]! + sum[(k + 1) % PHASES]!) / 4 - mean;
}

function strongest(at: (phase: number) => number): number {
  let peak = 0;
  for (let k = 1; k < PHASES; k++) if (at(k) > at(peak)) peak = k;
  return peak;
}

/** How well a tempo fits: strength on the beats and halfway between them, above the average. */
interface Comb { bpm: number; on: number; half: number }
const score = (c: Comb) => c.on + 0.5 * c.half;
const better = (x: Comb, y: Comb) => (score(y) > score(x) ? y : x);

/** Each part of the song finds its own first beat, so several short parts also follow a tempo that drifts. */
function comb(parts: Pulse[], bpm: number): Comb {
  const c: Comb = { bpm, on: 0, half: 0 };
  for (const p of parts) {
    const at = fold(p, 60000 / bpm), k = strongest(at);
    c.on += at(k) / parts.length;
    c.half += at(k + PHASES / 2) / parts.length;
  }
  return c;
}

/** Strength of the beats after the first one, when the song is counted in bars of `beats`. */
function weakBeats(p: Pulse, barMs: number, beats: number): number {
  const at = fold(p, barMs), k = strongest(at);
  let sum = 0;
  for (let b = 1; b < beats; b++) sum += at(k + (b * PHASES) / beats);
  return sum / (beats - 1);
}

/** Tempos that share beats with another one (half, double, in three, dotted): they always score too. */
const RELATED = [1 / 3, 1 / 2, 2 / 3, 3 / 4, 1, 4 / 3, 3 / 2, 2, 3];
/** From this share of the beat's strength on, the half-beats are beats themselves and the tempo is the double one. */
const EVEN_PULSE = 0.4;
/** The best tempo must beat every unrelated one by this factor. Noise reaches 1.2, music with a steady beat 1.7 and more. */
const CERTAIN = 1.6;
/** Counted in bars of two or three, the beats after the first must reach this share of the beat's strength to be sure. */
const PRESENT = 0.1;
/** Length of the parts when the song does not keep one tempo. */
const PART_MS = 8000;

/** The best tempo over the given parts, and how many times it beats every unrelated one (0: too short to tell). */
function bestTempo(parts: Pulse[], seconds: number): { best: Comb; lead: number } {
  // between two steps the grid moves by about a tenth of a beat over a part, so no tempo is passed over
  const step = Math.max(0.02, Math.min(0.25, 7 / Math.max(1, seconds)));
  const combs: Comb[] = [];
  for (let bpm = MIN_BPM; bpm <= MAX_BPM; bpm += step) combs.push(comb(parts, bpm));
  const top = combs.reduce(better);
  const peakWidth = 90 / Math.max(1, seconds); // tempos this close to each other are one peak
  let other = 0;
  for (const c of combs) if (!RELATED.some((r) => Math.abs(c.bpm - r * top.bpm) <= peakWidth * Math.max(1, r))) other = Math.max(other, score(c));
  const near = (bpm: number) => {
    let best = comb(parts, bpm);
    for (let d = step / 8; d <= step; d += step / 8) best = better(better(best, comb(parts, bpm - d)), comb(parts, bpm + d));
    return best;
  };
  // half or double tempo: both fit, and the strength between the slower beats decides
  let best = near(top.bpm);
  const slower = best.bpm / 2 >= MIN_BPM ? near(best.bpm / 2) : best;
  if (slower.bpm * 2 <= MAX_BPM + 2 * step) best = slower.half >= EVEN_PULSE * slower.on ? near(slower.bpm * 2) : slower;
  // most recorded music has a whole-number tempo: take it when it fits as well
  const whole = comb(parts, Math.round(best.bpm));
  if (score(whole) >= score(best) * 0.93) best = whole;
  return { best, lead: other > 0 ? score(top) / other : 0 };
}

/**
 * One steady tempo for the whole song (70–180 BPM) and the time of its first beat. Every tempo is scored by how
 * strongly the attacks gather on its beats over the whole song, so attacks that are weak one by one still add up.
 */
export function estimateTempo(a: OnsetAnalysis): TempoEstimate {
  const p = pulseOf(a);
  if (!p.value.some((v) => v > 0)) return { bpm: 120, offsetMs: 0, certain: false }; // silence
  const spanMs = p.ms[p.ms.length - 1]! - p.ms[0]!;
  let { best, lead } = bestTempo([p], spanMs / 1000);
  const certain = lead >= CERTAIN && [2, 3].every((beats) => weakBeats(p, (beats * 60000) / best.bpm, beats) >= PRESENT * best.on);
  if (lead < CERTAIN && spanMs > 2 * PART_MS) {
    // no single tempo fits: perhaps it drifts, as in live playing. Short parts show the tempo around which it does.
    const count = Math.round(spanMs / PART_MS), size = Math.ceil(p.ms.length / count);
    const parts: Pulse[] = [];
    for (let i = 0; i < p.ms.length; i += size) parts.push({ ms: p.ms.subarray(i, i + size), value: p.value.subarray(i, i + size) });
    best = bestTempo(parts, PART_MS / 1000).best;
  }
  const bpm = Math.round(best.bpm * 100) / 100, beatMs = 60000 / bpm;
  // where in the beat: the strongest phase, then the attacks around it (they are sharper than the phase)
  const rough = (strongest(fold(p, beatMs)) / PHASES) * beatMs;
  let shift = 0, weight = 0, count = 0;
  for (const peak of pickPeaks(a)) {
    const d = ((((peak.ms - rough) % beatMs) + beatMs * 1.5) % beatMs) - beatMs / 2;
    if (Math.abs(d) < beatMs * 0.15) { shift += d * peak.strength; weight += peak.strength; count++; }
  }
  const offsetMs = Math.round(rough + (count >= 8 ? shift / weight : 0) + beatMs) % Math.round(beatMs);
  return { bpm, offsetMs, certain };
}

/** A stretch this long without notes is filled when music plays in it. */
const MAX_GAP_MS = 4000;
/** Mean flux above this is music, below it silence (or a held, unchanging tone). */
const AUDIBLE_FLUX = 0.03;

/**
 * A pulse every `everyMs` (a multiple of the grid step) for long stretches where music plays but no attack was
 * found. `slots` are all detected attacks, before thinning: a stretch thinned on purpose is not filled again.
 */
function gapPulse(a: OnsetAnalysis, slots: Map<number, Peak>, timing: Timing, step: number, everyMs: number, durationMs: number): Array<[number, Peak]> {
  const added: Array<[number, Peak]> = [];
  const every = Math.max(1, Math.round(everyMs / step));
  const timeOf = (k: number) => timing.offsetMs + k * step;
  const audible = (ms: number) => {
    const c = (ms - a.centerMs) / a.hopMs, r = 500 / a.hopMs;
    let sum = 0, count = 0;
    for (let f = Math.max(0, Math.round(c - r)); f <= Math.min(a.flux.length - 1, Math.round(c + r)); f++) { sum += a.flux[f]!; count++; }
    return count > 0 && sum / count >= AUDIBLE_FLUX;
  };
  const taken = [...slots.keys()].sort((x, y) => x - y);
  const first = Math.ceil(-timing.offsetMs / step), end = Math.floor((durationMs - 1 - timing.offsetMs) / step);
  const edges = [first - 1, ...taken, end + 1];
  for (let i = 1; i < edges.length; i++) {
    const from = edges[i - 1]!, to = edges[i]!;
    if ((to - from) * step <= MAX_GAP_MS) continue;
    // whole multiples of the pulse, so the filled notes fall on beats
    for (let k = Math.ceil((from + 1) / every) * every; k < to; k += every) {
      if (k - from < every && from >= first) continue; // keep a distance to the notes on both sides
      if (to - k < every && to <= end) continue;
      const ms = timeOf(k);
      if (audible(ms)) added.push([k, { ms, strength: 0, frame: Math.max(0, Math.min(a.flux.length - 1, Math.round((ms - a.centerMs) / a.hopMs))) }]);
    }
  }
  return added;
}

/** Notes from the detected onsets, snapped to the beat grid and thinned to the chosen density. */
export function autoMap(a: OnsetAnalysis, timing: Timing, opts: { density: Density; durationMs: number }): Note[] {
  const { perBeat, perSecond } = DENSITY[opts.density];
  const step = 60000 / timing.bpm / perBeat;
  // strongest peak per grid slot
  const slots = new Map<number, Peak>();
  for (const p of pickPeaks(a)) {
    const k = Math.round((p.ms - timing.offsetMs) / step);
    const t = timing.offsetMs + k * step;
    if (t < 0 || t > opts.durationMs - 1 || Math.abs(t - p.ms) > step / 2) continue;
    const cur = slots.get(k);
    if (!cur || p.strength > cur.strength) slots.set(k, p);
  }
  const maxNotes = Math.max(1, Math.floor((opts.durationMs / 1000) * perSecond));
  const kept = [...slots.entries()].sort((x, y) => y[1].strength - x[1].strength).slice(0, maxNotes);
  const beat = 60000 / timing.bpm;
  const chosen = [...kept, ...gapPulse(a, slots, timing, step, opts.density === "easy" ? 2 * beat : beat, opts.durationMs)].sort((x, y) => x[0] - y[0]);
  const notes: Note[] = [];
  let last = -1, repeat = 0;
  for (const [k, p] of chosen) {
    // band with the most new energy around the onset picks the lane
    const e = [0, 0, 0, 0];
    for (let f = Math.max(0, p.frame - 1); f <= Math.min(a.flux.length - 1, p.frame + 1); f++) for (let b = 0; b < 4; b++) e[b]! += a.bands[f * 4 + b]!;
    const order = [0, 1, 2, 3].sort((x, y) => e[y]! - e[x]!);
    let lane = BAND_LANE[order[0]!]!;
    if (lane === last && repeat >= 2) lane = BAND_LANE[order[1]!]!; // no more than three in a row on one lane
    repeat = lane === last ? repeat + 1 : 0;
    last = lane;
    notes.push({ t: Math.round(timing.offsetMs + k * step), lane, type: "tap" });
  }
  return sortNotes(notes);
}

/**
 * Long lines and circles per minute, and beats per line. The game's medians per minute are, for lines, about 2
 * (Easy) to 17 (Expert), and for circles 12 to 22; these are lower, because the player gets them on top of a map
 * that is already as dense as the game's.
 */
export const ELEMENT_DENSITY: Record<Density, { lines: number; circles: number; beats: number }> = {
  easy: { lines: 2, circles: 6, beats: 4 },
  normal: { lines: 4, circles: 9, beats: 4 },
  hard: { lines: 6, circles: 12, beats: 3 },
};

/** Musicians for a circle, by the band with the most new sound (low, low-mid, high-mid, high), used in turn. */
const CUE_BY_BAND: CueInstrument[][] = [
  ["doubleBass", "timpani", "cello"],
  ["cello", "horn", "viola"],
  ["trumpet", "violins", "woodwinds"],
  ["violin1", "flute", "brass"],
];

/** Adds long lines and circles to a generated map. Lines never overlap; circles stay clear of them. */
export function autoElements(a: OnsetAnalysis, timing: Timing, opts: { density: Density; durationMs: number; notes: Note[]; sides?: SideChange[] }): { dynamics: Dynamics[]; cues: Cue[] } {
  const want = ELEMENT_DENSITY[opts.density];
  const sides = opts.sides ?? [];
  const beat = 60000 / timing.bpm;
  const first = opts.notes.length ? Math.min(...opts.notes.map((n) => n.t)) : 0;
  const last = opts.notes.length ? Math.max(...opts.notes.map((n) => n.t)) : 0;
  const at = (k: number) => Math.round(timing.offsetMs + k * beat);
  const mean = (from: number, to: number) => {
    const f0 = Math.max(0, Math.round(from / a.hopMs)), f1 = Math.min(a.level.length, Math.round(to / a.hopMs));
    let s = 0;
    for (let f = f0; f < f1; f++) s += a.level[f]!;
    return f1 > f0 ? s / (f1 - f0) : 0;
  };
  // bars from the first note to the last, with their loudness
  const bars: Array<{ k: number; t: number; loud: number; attack: number; frame: number }> = [];
  for (let k = Math.max(0, 4 * Math.floor((first - timing.offsetMs) / beat / 4)); at(k) <= last; k += 4) {
    const t = at(k);
    if (t <= first) continue;
    const c = Math.round((t - a.centerMs) / a.hopMs), r = Math.max(1, Math.round(60 / a.hopMs));
    let attack = 0, frame = Math.max(0, c);
    for (let f = Math.max(0, c - r); f <= Math.min(a.flux.length - 1, c + r); f++) if (a.flux[f]! > attack) { attack = a.flux[f]!; frame = f; }
    bars.push({ k, t, loud: mean(t, t + want.beats * beat), attack, frame });
  }
  const minutes = Math.max(0, last - first) / 60000;
  const sorted = bars.map((b) => b.loud).filter((v) => v > 0.02).sort((x, y) => x - y);
  if (!sorted.length) return { dynamics: [], cues: [] };
  const median = sorted[sorted.length >> 1]!, quiet = sorted[Math.floor(sorted.length * 0.2)]!;

  // ---- long lines: loud bars get a yellow one (hold), quiet bars a blue one (hold low); spread over the song
  const dynamics: Dynamics[] = [];
  const spacing = (60000 / want.lines) * 0.55;
  const place = (kind: "sustain" | "contain", list: typeof bars, count: number) => {
    for (const b of list) {
      if (count <= 0) break;
      const endT = at(b.k + want.beats);
      if (endT > opts.durationMs || dynamics.some((d) => Math.abs(d.t - b.t) < spacing)) continue;
      dynamics.push({ t: b.t, endT, kind, side: lineSideFor(sideAt(sides, b.t)) });
      count--;
    }
  };
  const total = Math.max(1, Math.round(minutes * want.lines));
  place("contain", bars.filter((b) => b.loud > 0.02 && b.loud <= Math.min(quiet, median * 0.85)).sort((x, y) => x.loud - y.loud), Math.round(total * 0.35));
  place("sustain", bars.filter((b) => b.loud >= median).sort((x, y) => y.loud - x.loud), total - dynamics.length);
  dynamics.sort((x, y) => x.t - y.t);

  // ---- circles: bar starts with a strong attack or a new side, one beat clear of every line
  const cues: Cue[] = [];
  const used = [0, 0, 0, 0];
  const gap = (60000 / want.circles) * 0.55;
  const newSide = (t: number) => sides.some((s) => s.t <= t && t - s.t < 2 * beat);
  const chosen: typeof bars = [];
  for (const b of [...bars].sort((x, y) => y.attack + (newSide(y.t) ? 1 : 0) - (x.attack + (newSide(x.t) ? 1 : 0)) || x.t - y.t)) {
    if (chosen.length >= Math.round(minutes * want.circles)) break;
    if (b.loud <= 0.02 || chosen.some((c) => Math.abs(c.t - b.t) < gap)) continue;
    if (dynamics.some((d) => b.t > d.t - beat && b.t < d.endT + beat)) continue;
    chosen.push(b);
  }
  chosen.sort((x, y) => x.t - y.t);
  const loudest = Math.max(...chosen.map((c) => c.loud));
  for (const b of chosen) {
    const e = [0, 1, 2, 3].map((i) => a.bands[b.frame * 4 + i] ?? 0);
    const band = e.indexOf(Math.max(...e));
    const group = CUE_BY_BAND[band]!;
    cues.push({ t: b.t, instrument: b.loud === loudest ? "tutti" : group[used[band]!++ % group.length]! });
  }
  return { dynamics, cues };
}
