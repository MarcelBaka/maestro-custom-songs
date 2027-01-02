import { describe, expect, it } from "vitest";
import { analyzeOnsets, autoMap, estimateTempo, pickPeaks } from "../src/core/automap";

const SR = 22050;

/** Bursts on every beat: low (110 Hz) on even beats, high (5 kHz) on odd beats, over quiet noise. */
function beats(opts: { bpm: number; offsetMs: number; seconds: number }) {
  const out = new Float32Array(Math.round(SR * opts.seconds));
  let seed = 7;
  for (let i = 0; i < out.length; i++) { seed = (seed * 1103515245 + 12345) % 2147483648; out[i] = ((seed / 2147483648) - 0.5) * 0.01; }
  const beatMs = 60000 / opts.bpm;
  const onsets: Array<{ ms: number; low: boolean }> = [];
  for (let k = 0, ms = opts.offsetMs; ms < opts.seconds * 1000 - 100; k++, ms += beatMs) {
    const low = k % 2 === 0;
    onsets.push({ ms, low });
    const start = Math.round((ms / 1000) * SR), len = Math.round(0.08 * SR);
    for (let i = 0; i < len && start + i < out.length; i++) {
      const env = Math.min(1, i / (0.004 * SR)) * Math.exp(-i / (0.025 * SR));
      out[start + i]! += 0.6 * env * Math.sin((2 * Math.PI * (low ? 110 : 5000) * i) / SR);
    }
  }
  return { samples: out, onsets };
}

/** Repeatable random numbers, 0..1. */
function random(seed: number) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Adds a tone of four harmonics that swells for `attack` seconds and then holds or fades (`fade` seconds). */
function tone(out: Float32Array, r: () => number, o: { at: number; length: number; hz: number; gain: number; attack: number; fade?: number }) {
  const phases = [r(), r(), r(), r()].map((x) => x * 2 * Math.PI);
  for (let i = Math.max(0, Math.round(o.at * SR)); i < Math.min(out.length, Math.round((o.at + o.length) * SR)); i++) {
    const t = i / SR - o.at, swell = t < o.attack ? 0.5 - 0.5 * Math.cos((Math.PI * t) / o.attack) : 1, end = Math.min(1, (o.length - t) / 0.15);
    let v = 0;
    for (let h = 1; h <= 4; h++) v += Math.sin(2 * Math.PI * o.hz * h * t + phases[h - 1]!) / (h * h);
    out[i]! += o.gain * swell * end * (o.fade ? Math.exp(-t / o.fade) : 1) * v;
  }
}

/** Soft orchestral music: quiet pads without a pulse first, then chords every two bars, soft notes on the beats and noise. */
function softMusic(o: { bpm: number; beatsPerBar: number; offsetMs: number; seconds: number; quiet: number; seed: number }) {
  const out = new Float32Array(SR * o.seconds), r = random(o.seed), beat = 60 / o.bpm, roots = [110, 130.8, 98, 87.3, 146.8, 116.5];
  for (let t = 0; t < o.quiet; t += 2.1 + r() * 3) tone(out, r, { at: t, length: 5, hz: 2 * roots[Math.floor(r() * 6)]!, gain: 0.012, attack: 1.2 });
  const first = Math.ceil((o.quiet - o.offsetMs / 1000) / beat);
  for (let c = 0, t = o.offsetMs / 1000 + first * beat; t < o.seconds - 0.5; c++, t += beat) {
    const inBar = c % o.beatsPerBar, root = roots[Math.floor(c / (2 * o.beatsPerBar)) % 6]!, late = () => (r() - 0.5) * 0.02;
    if (c % (2 * o.beatsPerBar) === 0) for (const m of [1, 1.5, 2, 2.5]) tone(out, r, { at: t + late(), length: 2 * o.beatsPerBar * beat + 0.3, hz: root * m, gain: 0.05, attack: 0.18 });
    tone(out, r, { at: t + late(), length: 1.2, hz: root * [4, 6, 5, 8][inBar]!, gain: inBar ? 0.025 + 0.02 * r() : 0.06, attack: 0.06, fade: 0.5 });
    if (r() < 0.5) tone(out, r, { at: t + beat / 2 + late(), length: 1, hz: root * [5, 8, 6, 4][Math.floor(r() * 4)]!, gain: 0.03, attack: 0.06, fade: 0.4 });
  }
  let low = 0;
  for (let i = 0; i < out.length; i++) { const w = r() * 2 - 1; low += 0.2 * (w - low); out[i]! += 0.004 * (0.4 * w + low); }
  return out;
}

/** Distance of two offsets on the beat grid, in ms. */
function phaseError(offsetMs: number, expected: number, bpm: number) {
  const beat = 60000 / bpm;
  return Math.abs(((((offsetMs - expected) % beat) + beat * 1.5) % beat) - beat / 2);
}

describe("auto-map", () => {
  it("finds an onset at every beat", () => {
    const { samples, onsets } = beats({ bpm: 120, offsetMs: 250, seconds: 10 });
    const peaks = pickPeaks(analyzeOnsets(samples, SR));
    for (const o of onsets) expect(peaks.some((p) => Math.abs(p.ms - o.ms) < 35)).toBe(true);
    expect(peaks.length).toBeLessThan(onsets.length * 1.5);
  });

  it.each([[120, 250], [96, 100], [150, 400]])("detects the tempo and offset of a %s BPM pulse", (bpm, offsetMs) => {
    const { samples } = beats({ bpm, offsetMs, seconds: 14 });
    const t = estimateTempo(analyzeOnsets(samples, SR));
    expect(Math.abs(t.bpm - bpm)).toBeLessThanOrEqual(1);
    const beatMs = 60000 / bpm;
    const phaseErr = Math.abs(((t.offsetMs - offsetMs) % beatMs + beatMs * 1.5) % beatMs - beatMs / 2);
    expect(phaseErr).toBeLessThan(30);
  });

  it("places notes on the beats, low sounds on Down and high sounds on Up", () => {
    const { samples, onsets } = beats({ bpm: 120, offsetMs: 250, seconds: 10 });
    const a = analyzeOnsets(samples, SR);
    const notes = autoMap(a, { bpm: 120, offsetMs: 250, snap: 4 }, { density: "normal", durationMs: 10000 });
    expect(notes.length).toBeGreaterThanOrEqual(onsets.length - 1);
    let laneOk = 0;
    for (const n of notes) {
      const o = onsets.find((x) => Math.abs(x.ms - n.t) < 2);
      expect(o).toBeDefined();
      if (o && n.lane === (o.low ? 0 : 3)) laneOk++;
    }
    expect(laneOk / notes.length).toBeGreaterThan(0.85);
    expect(notes.every((n) => n.type === "tap" && n.t >= 0 && n.t < 10000)).toBe(true);
  });

  it("respects the density: easy has fewer notes than hard and never two in one beat", () => {
    const { samples } = beats({ bpm: 240, offsetMs: 0, seconds: 10 }); // a hit every 250 ms
    const a = analyzeOnsets(samples, SR);
    const timing = { bpm: 120, offsetMs: 0, snap: 4 as const };
    const easy = autoMap(a, timing, { density: "easy", durationMs: 10000 });
    const hard = autoMap(a, timing, { density: "hard", durationMs: 10000 });
    expect(easy.length).toBeLessThan(hard.length);
    expect(easy.length).toBeLessThanOrEqual(12);
    for (let i = 1; i < easy.length; i++) expect(easy[i]!.t - easy[i - 1]!.t).toBeGreaterThanOrEqual(499);
  });

  it("gives a soft intro a steady pulse, but leaves silence empty", () => {
    // regression: a sung intro without clear attacks got no notes, so the player waited 20 s for the first one
    const { samples: hits } = beats({ bpm: 120, offsetMs: 0, seconds: 6 });
    const seconds = 24, out = new Float32Array(SR * seconds);
    let seed = 3;
    for (let i = 0; i < out.length; i++) { seed = (seed * 1103515245 + 12345) % 2147483648; out[i] = ((seed / 2147483648) - 0.5) * 0.0002; } // 0-6 s: dither only
    for (let i = SR * 6; i < SR * 18; i++) { // 6-18 s: a swell of voices with vibrato
      const t = i / SR, env = Math.min(1, (t - 6) / 2);
      for (const hz of [220, 330, 440, 660]) out[i]! += 0.06 * env * Math.sin(2 * Math.PI * hz * t + 4 * Math.sin(2 * Math.PI * 5 * t));
    }
    out.set(hits, SR * 18);
    const a = analyzeOnsets(out, SR);
    const timing = { bpm: 120, offsetMs: 0, snap: 4 as const };
    for (const density of ["easy", "normal", "hard"] as const) {
      const t = autoMap(a, timing, { density, durationMs: seconds * 1000 }).map((n) => n.t);
      expect(t.filter((x) => x < 5000)).toEqual([]);
      const intro = t.filter((x) => x >= 7000 && x < 18000);
      expect(intro[0]).toBeLessThanOrEqual(8500);
      for (let i = 1; i < intro.length; i++) expect(intro[i]! - intro[i - 1]!).toBeLessThanOrEqual(4000);
      expect(intro.every((x) => x % 500 === 0 || density !== "easy")).toBe(true);
      expect(new Set(t).size).toBe(t.length);
    }
  });

  it("returns nothing for silence", () => {
    expect(autoMap(analyzeOnsets(new Float32Array(SR * 3), SR), { bpm: 120, offsetMs: 0, snap: 4 }, { density: "hard", durationMs: 3000 })).toEqual([]);
  });
});

describe("tempo estimate", () => {
  const tempoOf = (samples: Float32Array) => estimateTempo(analyzeOnsets(samples, SR));
  /** Hits on every beat with the given strengths in turn, and softer ones halfway between when `half` is given. */
  const hits = (o: { bpm: number; offsetMs: number; seconds: number; strengths?: number[]; half?: number }) => {
    const out = new Float32Array(SR * o.seconds), r = random(5), beat = 60000 / o.bpm, strengths = o.strengths ?? [1];
    for (let i = 0; i < out.length; i++) out[i] = (r() - 0.5) * 0.01;
    const hit = (ms: number, hz: number, gain: number) => {
      const start = Math.round((ms / 1000) * SR);
      for (let i = 0; i < 0.08 * SR && start + i < out.length; i++) out[start + i]! += 0.6 * gain * Math.min(1, i / (0.004 * SR)) * Math.exp(-i / (0.025 * SR)) * Math.sin((2 * Math.PI * hz * i) / SR);
    };
    for (let k = 0, ms = o.offsetMs; ms < o.seconds * 1000 - 100; k++, ms += beat) {
      hit(ms, 200, strengths[k % strengths.length]!);
      if (o.half) hit(ms + beat / 2, 6000, o.half);
    }
    return out;
  };

  it.each([70, 77, 84, 90, 96, 103, 110, 120, 128, 140, 150, 160, 174, 180])("finds clear clicks at %s BPM", (bpm) => {
    const t = tempoOf(hits({ bpm, offsetMs: 137, seconds: 20 }));
    expect(t).toMatchObject({ bpm, certain: true });
    expect(phaseError(t.offsetMs, 137, bpm)).toBeLessThan(15);
  });

  it.each([75, 100, 140])("does not halve %s BPM when every second beat is softer", (bpm) => {
    expect(tempoOf(hits({ bpm, offsetMs: 60, seconds: 30, strengths: [1, 0.35] }))).toMatchObject({ bpm, certain: true });
  });

  it.each([76, 88])("does not double %s BPM when soft hits fall between the beats", (bpm) => {
    expect(tempoOf(hits({ bpm, offsetMs: 60, seconds: 30, half: 0.1 }))).toMatchObject({ bpm, certain: true });
  });

  it("keeps a tempo that is not a whole number", () => {
    expect(Math.abs(tempoOf(hits({ bpm: 103.5, offsetMs: 60, seconds: 60 })).bpm - 103.5)).toBeLessThanOrEqual(0.03);
  });

  // regression: soft orchestral music at 96 BPM in three after a quiet opening was taken for 88 BPM
  it.each([[96, 3, 598], [84, 3, 598], [76, 4, 300], [120, 4, 98], [132, 2, 144]])("finds %s BPM in %s in soft music with a quiet opening", (bpm, beatsPerBar, offsetMs) => {
    const t = tempoOf(softMusic({ bpm, beatsPerBar, offsetMs, seconds: 80, quiet: 30, seed: 11 }));
    expect(t).toMatchObject({ bpm, certain: true });
    expect(phaseError(t.offsetMs, offsetMs, bpm)).toBeLessThan(45); // the notes swell for 60 ms: their start is not sharp
  });

  it("is uncertain without a steady pulse", () => {
    const r = random(3), noise = new Float32Array(SR * 40).map(() => (r() - 0.5) * 0.2);
    expect(tempoOf(noise).certain).toBe(false);
    expect(tempoOf(softMusic({ bpm: 96, beatsPerBar: 3, offsetMs: 0, seconds: 40, quiet: 40, seed: 2 })).certain).toBe(false);
    expect(tempoOf(hits({ bpm: 120, offsetMs: 0, seconds: 3 })).certain).toBe(false); // too short to tell
    expect(tempoOf(new Float32Array(SR * 3))).toEqual({ bpm: 120, offsetMs: 0, certain: false });
    expect(tempoOf(new Float32Array(0))).toEqual({ bpm: 120, offsetMs: 0, certain: false });
  });

  it("gives the average of a tempo that drifts, as uncertain", () => {
    const out = hits({ bpm: 1, offsetMs: 0, seconds: 100, strengths: [0] }), one = hits({ bpm: 60, offsetMs: 0, seconds: 1 }).subarray(0, Math.round(0.08 * SR));
    for (let t = 0.2; t < 99; t += (60 / 112) * (1 + 0.01 * Math.sin((2 * Math.PI * t) / 50))) out.set(one, Math.round(t * SR));
    const t = tempoOf(out);
    expect(t.certain).toBe(false);
    expect(Math.abs(t.bpm - 112)).toBeLessThanOrEqual(1.2);
  });
});
