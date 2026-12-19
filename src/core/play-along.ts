import type { Note } from "./types";

export type Judgement = "perfect" | "good" | "miss";
export const PERFECT_MS = 50;
export const GOOD_MS = 120;

/**
 * Scoring for the editor's game-style preview: press the arrow of the gesture when it reaches the hit line.
 * Windows are generous guesses, not the game's real timing; the point is to feel whether a map is playable.
 */
export class PlayAlong {
  readonly judged = new Map<number, Judgement>();
  readonly counts: Record<Judgement, number> = { perfect: 0, good: 0, miss: 0 };
  wrong = 0;
  combo = 0;
  maxCombo = 0;

  constructor(readonly notes: Note[], startMs = 0) {
    // notes before the start position do not count
    notes.forEach((n, i) => { if (n.t < startMs - GOOD_MS) this.judged.set(i, "miss"); });
  }

  private mark(i: number, j: Judgement): Judgement {
    this.judged.set(i, j);
    this.counts[j]++;
    this.combo = j === "miss" ? 0 : this.combo + 1;
    this.maxCombo = Math.max(this.maxCombo, this.combo);
    return j;
  }

  /** A key press for `lane` at `ms`: judges the closest open note in that lane, or counts a wrong press. */
  hit(ms: number, lane: number): { judgement: Judgement | "wrong"; index?: number } {
    let best = -1, bestDist = Infinity;
    this.notes.forEach((n, i) => {
      if (this.judged.has(i) || n.lane !== lane) return;
      const d = Math.abs(n.t - ms);
      if (d <= GOOD_MS && d < bestDist) { best = i; bestDist = d; }
    });
    if (best < 0) { this.wrong++; this.combo = 0; return { judgement: "wrong" }; }
    return { judgement: this.mark(best, bestDist <= PERFECT_MS ? "perfect" : "good"), index: best };
  }

  /** Notes that went past the hit line without a press become misses. */
  update(ms: number): number[] {
    const missed: number[] = [];
    this.notes.forEach((n, i) => { if (!this.judged.has(i) && ms - n.t > GOOD_MS) { this.mark(i, "miss"); missed.push(i); } });
    return missed;
  }

  get accuracy(): number {
    const total = this.counts.perfect + this.counts.good + this.counts.miss;
    return total ? (this.counts.perfect + 0.5 * this.counts.good) / total : 1;
  }
}
