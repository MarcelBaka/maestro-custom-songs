/**
 * The editor's one clock. Song time is always worked out from the audio clock (AudioContext.currentTime), so the
 * waveform, the timeline, the preview and the scheduled clicks can never drift apart — also after many loops.
 * Pure arithmetic: the audio engine feeds it, tests feed it made-up times.
 */
export interface Loop {
  fromMs: number;
  toMs: number;
}

/** Shorter loops are refused: they would only buzz. */
export const MIN_LOOP_MS = 200;

/** The two markers as the user set them, in any order, and whether the loop is switched on. */
export interface LoopMarks {
  a: number | null;
  b: number | null;
  on: boolean;
}
export const NO_LOOP: LoopMarks = { a: null, b: null, on: false };

/** The range between the markers (the order does not matter), kept inside the song; null while it cannot be played. */
export function loopRange(m: LoopMarks, durationMs: number): Loop | null {
  if (m.a === null || m.b === null) return null;
  const inside = (v: number) => Math.max(0, Math.min(v, durationMs));
  const fromMs = inside(Math.min(m.a, m.b)), toMs = inside(Math.max(m.a, m.b));
  return toMs - fromMs < MIN_LOOP_MS ? null : { fromMs, toMs };
}

/** Why there is no loop yet, in the user's words; empty when there is one. */
export function loopProblem(m: LoopMarks, durationMs: number): string {
  if (m.a === null && m.b === null) return "Set A and B first";
  if (m.a === null) return "Set A, the start of the loop";
  if (m.b === null) return "Set B, the end of the loop";
  return loopRange(m, durationMs) ? "" : `A and B are too close — a loop needs at least ${MIN_LOOP_MS / 1000} s inside the song`;
}

/** A stretch of song time without a jump in it, and where it starts on the unbroken time line. */
export interface Span {
  fromMs: number;
  toMs: number;
  linearMs: number;
}

export class SongClock {
  playing = false;
  private anchorCtx = 0;
  private anchorMs = 0;
  private loop: Loop | null = null;
  durationMs = 0;

  /** Playback starts at `atMs` when the audio clock reads `ctxTime` (seconds). */
  start(ctxTime: number, atMs: number, loop: Loop | null = null): void {
    this.playing = true;
    this.anchorCtx = ctxTime;
    this.anchorMs = atMs;
    // a start behind B plays on to the end, as the audio node does
    this.loop = loop && atMs < loop.toMs ? loop : null;
  }

  stop(atMs: number): void {
    this.playing = false;
    this.anchorMs = atMs;
    this.loop = null;
  }

  /** True while the music will jump back from B to A. */
  get looping(): boolean {
    return this.loop !== null;
  }

  /** Time played since the start, added to the start position: grows on through every loop. Never runs backwards. */
  linearAt(ctxTime: number): number {
    return this.playing ? this.anchorMs + Math.max(0, (ctxTime - this.anchorCtx) * 1000) : this.anchorMs;
  }

  private song(linearMs: number): number {
    const l = this.loop;
    if (l && linearMs >= l.toMs) return l.fromMs + ((linearMs - l.toMs) % (l.toMs - l.fromMs));
    return Math.min(linearMs, this.durationMs);
  }

  positionAt(ctxTime: number): number {
    return this.song(this.linearAt(ctxTime));
  }

  /** How often the music has jumped back to A since the start. */
  passesAt(ctxTime: number): number {
    const l = this.loop, t = this.linearAt(ctxTime);
    return l && t >= l.toMs ? 1 + Math.floor((t - l.toMs) / (l.toMs - l.fromMs)) : 0;
  }

  /** Splits a stretch of unbroken time into the stretches of the song that are heard in it. */
  spans(fromLinear: number, toLinear: number): Span[] {
    const out: Span[] = [];
    let at = fromLinear;
    while (at < toLinear && out.length < 1000) {
      const from = this.song(at);
      if (!this.loop) {
        if (at < this.durationMs) out.push({ fromMs: from, toMs: Math.min(this.durationMs, from + toLinear - at), linearMs: at });
        break;
      }
      const len = Math.min(toLinear - at, this.loop.toMs - from);
      if (len <= 0) break;
      out.push({ fromMs: from, toMs: from + len, linearMs: at });
      at += len;
    }
    return out;
  }

  /** The audio clock's reading at a point of unbroken time. */
  ctxTimeOf(linearMs: number): number {
    return this.anchorCtx + (linearMs - this.anchorMs) / 1000;
  }
}
