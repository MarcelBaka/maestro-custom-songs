import type { Note, Timing } from "../core/types";

/**
 * Web Audio playback. Song position is derived from AudioContext.currentTime (the audio clock),
 * and metronome/hitsound clicks are scheduled ahead on that same clock, so they stay sample-accurate.
 */
export class AudioEngine {
  readonly ctx = new AudioContext({ latencyHint: "interactive" });
  buffer: AudioBuffer | null = null;
  metronome = false;
  hitsounds = true;
  private readonly master = this.ctx.createGain();
  private readonly clicks = this.ctx.createGain();
  private source: AudioBufferSourceNode | null = null;
  private startCtxTime = 0;
  private startOffsetMs = 0;
  private scheduledUntilMs = 0;
  private timer: number | undefined;
  /** Number of clicks scheduled since load (used by the smoke test). */
  scheduledClicks = 0;
  onEnded: () => void = () => {};

  constructor(
    private readonly timing: () => Timing,
    private readonly notes: () => Note[],
  ) {
    this.master.connect(this.ctx.destination);
    this.clicks.gain.value = 0.6;
    this.clicks.connect(this.ctx.destination);
  }

  get playing(): boolean {
    return this.source !== null;
  }

  get durationMs(): number {
    return this.buffer ? this.buffer.duration * 1000 : 0;
  }

  async load(bytes: ArrayBuffer): Promise<AudioBuffer> {
    this.stop();
    this.buffer = await this.ctx.decodeAudioData(bytes.slice(0));
    this.scheduledClicks = 0;
    return this.buffer;
  }

  positionMs(): number {
    if (!this.source) return this.startOffsetMs;
    return Math.min(this.durationMs, this.startOffsetMs + (this.ctx.currentTime - this.startCtxTime) * 1000);
  }

  async play(): Promise<void> {
    if (!this.buffer || this.source) return;
    if (this.ctx.state !== "running") await this.ctx.resume();
    if (this.startOffsetMs >= this.durationMs - 1) this.startOffsetMs = 0;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(this.master);
    this.startCtxTime = this.ctx.currentTime + 0.05;
    src.start(this.startCtxTime, this.startOffsetMs / 1000);
    src.onended = () => {
      if (this.source === src) {
        this.halt(this.durationMs);
        this.onEnded();
      }
    };
    this.source = src;
    this.scheduledUntilMs = this.startOffsetMs;
    this.schedule();
    this.timer = window.setInterval(() => this.schedule(), 25);
  }

  pause(): void {
    if (this.source) this.halt(this.positionMs());
  }

  stop(): void {
    this.halt(0);
  }

  seek(ms: number): void {
    const was = this.playing;
    this.halt(Math.max(0, Math.min(ms, this.durationMs)));
    if (was) void this.play();
  }

  private halt(atMs: number): void {
    if (this.source) {
      const s = this.source;
      this.source = null;
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
      s.disconnect();
    }
    window.clearInterval(this.timer);
    this.startOffsetMs = atMs;
  }

  private ctxTimeFor(songMs: number): number {
    return this.startCtxTime + (songMs - this.startOffsetMs) / 1000;
  }

  /** Lookahead scheduler: everything in [scheduledUntil, now + 120 ms) is queued on the audio clock. */
  private schedule(): void {
    const from = this.scheduledUntilMs;
    const to = this.positionMs() + 120;
    if (to <= from) return;
    const t = this.timing();
    if (this.metronome) {
      const beat = 60000 / t.bpm;
      for (let k = Math.ceil((from - t.offsetMs) / beat); t.offsetMs + k * beat < to; k++) {
        const ms = t.offsetMs + k * beat;
        if (ms >= from && ms >= 0) this.click(this.ctxTimeFor(ms), k % 4 === 0 ? 1760 : 1100, 0.35);
      }
    }
    if (this.hitsounds) {
      for (const n of this.notes()) {
        if (n.t >= from && n.t < to) this.click(this.ctxTimeFor(n.t), 620 + n.lane * 140, 0.5, 0.05);
      }
    }
    this.scheduledUntilMs = to;
  }

  private click(when: number, freq: number, gain: number, len = 0.03): void {
    if (when < this.ctx.currentTime) return;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.frequency.value = freq;
    o.type = "triangle";
    g.gain.setValueAtTime(gain, when);
    g.gain.exponentialRampToValueAtTime(0.0001, when + len);
    o.connect(g).connect(this.clicks);
    o.start(when);
    o.stop(when + len + 0.01);
    this.scheduledClicks++;
  }
}
