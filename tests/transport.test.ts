import { describe, expect, it } from "vitest";
import { loopProblem, loopRange, MIN_LOOP_MS, NO_LOOP, SongClock } from "../src/core/transport";

const clock = (durationMs = 60_000) => { const c = new SongClock(); c.durationMs = durationMs; return c; };

describe("song clock", () => {
  it("follows the audio clock and never runs backwards before the sound starts", () => {
    const c = clock();
    c.start(10.05, 1000); // the source starts 50 ms from now
    expect(c.positionAt(10)).toBe(1000);
    expect(c.positionAt(10.05)).toBe(1000);
    expect(c.positionAt(12.05)).toBeCloseTo(3000, 6);
    c.stop(c.positionAt(12.05));
    expect(c.positionAt(99)).toBeCloseTo(3000, 6);
    c.start(100, 59_500);
    expect(c.positionAt(103)).toBe(60_000); // the end of the song
  });

  it("stays on the loop after many passes, to a fraction of a millisecond", () => {
    const c = clock(), loop = { fromMs: 8_123, toMs: 11_456 }, len = loop.toMs - loop.fromMs;
    c.start(5, 7_000, loop);
    expect(c.positionAt(5 + 1)).toBeCloseTo(8_000, 6); // on the way to A
    for (const pass of [0, 1, 2, 50, 1000]) {
      const at = 5 + (loop.toMs - 7_000 + pass * len) / 1000; // the moment of the jump number `pass`
      expect(c.positionAt(at + 1e-9)).toBeCloseTo(loop.fromMs, 3);
      expect(c.positionAt(at + 1)).toBeCloseTo(loop.fromMs + 1000, 3);
      expect(c.positionAt(at + len / 1000 - 1e-6)).toBeCloseTo(loop.toMs, 1);
      expect(c.passesAt(at + 1)).toBe(pass + 1);
    }
  });

  it("plays on when it is started behind the loop", () => {
    const c = clock();
    c.start(0, 20_000, { fromMs: 1000, toMs: 5000 });
    expect(c.looping).toBe(false);
    expect(c.positionAt(10)).toBeCloseTo(30_000, 6);
  });

  it("gives every moment of the loop to the scheduler exactly once", () => {
    const c = clock(), loop = { fromMs: 2_000, toMs: 2_500 };
    c.start(3, 1_900, loop);
    // 25 ms steps, as the scheduler takes them: 1.9 s to 2.5 s, then the loop again and again
    const heard: number[] = [];
    for (let l = 1_900; l < 4_000; l += 25) for (const s of c.spans(l, l + 25)) {
      expect(s.toMs - s.fromMs).toBeGreaterThan(0);
      // the click is due when the song is there (a microsecond later: the jump itself is one instant)
      expect(c.positionAt(c.ctxTimeOf(s.linearMs) + 1e-6)).toBeCloseTo(s.fromMs, 2);
      if (s.fromMs <= 2_100 && 2_100 < s.toMs) heard.push(c.ctxTimeOf(s.linearMs + 2_100 - s.fromMs));
    }
    expect(heard.map((x) => Math.round(x * 1000))).toEqual([3_200, 3_700, 4_200, 4_700]);
  });

  it("splits a window that crosses B and stops at the end of the song", () => {
    const c = clock(5_000);
    c.start(0, 4_950);
    expect(c.spans(4_950, 5_200)).toEqual([{ fromMs: 4_950, toMs: 5_000, linearMs: 4_950 }]);
    expect(c.spans(5_100, 5_200)).toEqual([]);
    c.start(0, 1_000, { fromMs: 1_000, toMs: 1_200 });
    expect(c.spans(1_150, 1_300).map((s) => [s.fromMs, s.toMs])).toEqual([[1_150, 1_200], [1_000, 1_100]]);
  });
});

describe("loop markers", () => {
  it("accepts them in any order and keeps them inside the song", () => {
    expect(loopRange({ a: 4000, b: 1000, on: true }, 60_000)).toEqual({ fromMs: 1000, toMs: 4000 });
    expect(loopRange({ a: 58_000, b: 99_000, on: true }, 60_000)).toEqual({ fromMs: 58_000, toMs: 60_000 });
    expect(loopRange({ a: -500, b: 1000, on: true }, 60_000)).toEqual({ fromMs: 0, toMs: 1000 });
  });
  it("says what is missing", () => {
    expect(loopProblem(NO_LOOP, 60_000)).toMatch(/A and B/);
    expect(loopProblem({ a: 1, b: null, on: false }, 60_000)).toMatch(/Set B/);
    expect(loopProblem({ a: null, b: 1, on: false }, 60_000)).toMatch(/Set A/);
    expect(loopProblem({ a: 1000, b: 1000 + MIN_LOOP_MS - 1, on: false }, 60_000)).toMatch(/too close/);
    expect(loopProblem({ a: 70_000, b: 80_000, on: false }, 60_000)).toMatch(/too close|inside/);
    expect(loopProblem({ a: 1000, b: 1000 + MIN_LOOP_MS, on: false }, 60_000)).toBe("");
  });
});
