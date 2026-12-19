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

  it("returns nothing for silence", () => {
    expect(autoMap(analyzeOnsets(new Float32Array(SR * 3), SR), { bpm: 120, offsetMs: 0, snap: 4 }, { density: "hard", durationMs: 3000 })).toEqual([]);
  });
});
