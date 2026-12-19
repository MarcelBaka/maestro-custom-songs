/**
 * Automatic note placement from audio ("auto-map"). Pure functions over mono samples, so they run in the
 * renderer on the decoded AudioBuffer and in unit tests on synthetic signals.
 *
 * 1. analyzeOnsets: spectral flux per ~11 ms frame (how much new sound starts), overall and in four
 *    frequency bands (low, low-mid, high-mid, high).
 * 2. estimateTempo: autocorrelation of the flux gives the beat period, the strongest phase gives the offset.
 * 3. autoMap: flux peaks become notes snapped to the beat grid, thinned to the chosen density; the band with
 *    the most new energy picks the lane (low → Down, low-mid → Left, high-mid → Right, high → Up).
 * The result is a starting point to edit, not a finished map.
 */
import { sortNotes } from "./project";
import type { Note, Timing } from "./types";

export interface OnsetAnalysis {
  /** Milliseconds between frames. */
  hopMs: number;
  /** Offset of a frame's window centre from its start, in ms (frame f is centred at f * hopMs + centerMs). */
  centerMs: number;
  /** Onset strength per frame (half-wave rectified spectral flux), normalized to 0..1. */
  flux: Float32Array;
  /** Flux per frame in the four lane bands, frame-major: bands[frame * 4 + band]. */
  bands: Float32Array;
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
  let prev = new Float64Array(half);
  const re = new Float64Array(FFT_SIZE), im = new Float64Array(FFT_SIZE);
  for (let f = 0; f < frames; f++) {
    const start = f * hop;
    for (let i = 0; i < FFT_SIZE; i++) { re[i] = samples[start + i]! * window[i]!; im[i] = 0; }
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
  return { hopMs: (hop / sampleRate) * 1000, centerMs: (FFT_SIZE / 2 / sampleRate) * 1000, flux, bands };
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

/** Beat period from the autocorrelation of the onset strength (70–180 BPM) and the phase that fits best. */
export function estimateTempo(a: OnsetAnalysis): { bpm: number; offsetMs: number } {
  const env = a.flux;
  let mean = 0;
  for (const v of env) mean += v;
  mean /= Math.max(1, env.length);
  const centered = env.map((v) => v - mean);
  const score = (bpm: number) => {
    const lag = 60000 / bpm / a.hopMs;
    let sc = 0;
    // samples one and two beats later: rewards a steady pulse, not a single repeat
    for (let i = 0; i + lag * 2 < centered.length; i++) sc += centered[i]! * (interp(centered, i + lag) + 0.5 * interp(centered, i + 2 * lag));
    return sc;
  };
  let rawBest = 120, rawScore = -Infinity;
  for (let bpm = 70; bpm <= 180; bpm += 0.25) {
    const sc = score(bpm);
    if (sc > rawScore) { rawScore = sc; rawBest = bpm; }
  }
  // octave errors (half or double tempo) score almost as high, e.g. when every other beat is accented;
  // a log-Gaussian preference around 120 BPM (a common choice in tempo estimators) decides between them
  const prior = (bpm: number) => Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
  let bestBpm = rawBest, bestWeighted = rawScore * prior(rawBest);
  for (const alt of [rawBest / 2, rawBest * 2]) {
    if (alt < 70 || alt > 180) continue;
    const w = score(alt) * prior(alt);
    if (w > bestWeighted) { bestWeighted = w; bestBpm = alt; }
  }
  // phase of the rough grid
  const roughBeat = 60000 / bestBpm;
  let bestOffset = 0, bestPhase = -Infinity;
  for (let off = 0; off < roughBeat; off += a.hopMs / 2) {
    let sum = 0;
    for (let t = off; (t - a.centerMs) / a.hopMs < env.length; t += roughBeat) sum += interp(env, (t - a.centerMs) / a.hopMs);
    if (sum > bestPhase) { bestPhase = sum; bestOffset = off; }
  }
  // refine: least-squares line through the onsets that sit near the rough grid (beat index → time).
  // Frame quantization limits the autocorrelation to ~1 BPM; the fit is accurate to a fraction of that.
  let beatMs = roughBeat, offsetMs = bestOffset;
  const matched: Array<[number, number]> = [];
  for (const p of pickPeaks(a)) {
    const n = Math.round((p.ms - bestOffset) / roughBeat);
    if (Math.abs(p.ms - (bestOffset + n * roughBeat)) < roughBeat * 0.15) matched.push([n, p.ms]);
  }
  if (matched.length >= 8) {
    const mx = matched.reduce((t, [n]) => t + n, 0) / matched.length, my = matched.reduce((t, [, y]) => t + y, 0) / matched.length;
    let sxy = 0, sxx = 0;
    for (const [n, y] of matched) { sxy += (n - mx) * (y - my); sxx += (n - mx) ** 2; }
    if (sxx > 0) { beatMs = sxy / sxx; offsetMs = my - beatMs * mx; }
  }
  let bpm = 60000 / beatMs;
  bpm = Math.abs(bpm - Math.round(bpm)) <= 0.15 ? Math.round(bpm) : Math.round(bpm * 10) / 10;
  const finalBeat = 60000 / bpm;
  offsetMs = ((offsetMs % finalBeat) + finalBeat) % finalBeat;
  return { bpm, offsetMs: Math.round(offsetMs) };
}

function interp(arr: Float32Array, x: number): number {
  if (x < 0) return 0;
  const i = Math.floor(x), f = x - i;
  if (i + 1 >= arr.length) return i < arr.length ? arr[i]! : 0;
  return arr[i]! * (1 - f) + arr[i + 1]! * f;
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
  const chosen = [...slots.entries()].sort((x, y) => y[1].strength - x[1].strength).slice(0, maxNotes).sort((x, y) => x[0] - y[0]);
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
