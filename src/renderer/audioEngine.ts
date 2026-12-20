import { DEFAULT_SOUND, type SoundSettings } from "../core/sound-settings";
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
  // music: source → bass (low shelf) → mid (peak) → treble (high shelf) → music gain → limiter → out
  readonly bass = this.ctx.createBiquadFilter();
  readonly mid = this.ctx.createBiquadFilter();
  readonly treble = this.ctx.createBiquadFilter();
  readonly master = this.ctx.createGain();
  // clicks: oscillators → high-pass (no low thump) → click gain → limiter
  private readonly clickFilter = this.ctx.createBiquadFilter();
  readonly clicks = this.ctx.createGain();
  /** Keeps music plus clicks from clipping (loud bass and a click at once used to distort). */
  private readonly limiter = this.ctx.createDynamicsCompressor();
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
    this.bass.type = "lowshelf";
    this.bass.frequency.value = 150;
    this.mid.type = "peaking";
    this.mid.frequency.value = 1000;
    this.mid.Q.value = 0.8;
    this.treble.type = "highshelf";
    this.treble.frequency.value = 4000;
    this.bass.connect(this.mid).connect(this.treble).connect(this.master).connect(this.limiter);
    this.clickFilter.type = "highpass";
    this.clickFilter.frequency.value = 400;
    this.clickFilter.connect(this.clicks).connect(this.limiter);
    this.limiter.threshold.value = -3;
    this.limiter.knee.value = 6;
    this.limiter.ratio.value = 12;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.12;
    this.limiter.connect(this.ctx.destination);
    this.applySound(DEFAULT_SOUND);
  }

  /** Volume and equaliser for listening in the editor (does not change the exported audio). */
  applySound(s: SoundSettings): void {
    const now = this.ctx.currentTime;
    const set = (p: AudioParam, v: number) => {
      p.cancelScheduledValues(now);
      if (this.ctx.state === "running" && this.playing) {
        // a 30 ms ramp while music plays, so moving a slider does not crackle
        p.setValueAtTime(p.value, now);
        p.linearRampToValueAtTime(v, now + 0.03);
      } else p.value = v; // nothing playing: apply at once (the audio clock may be paused)
    };
    set(this.master.gain, s.music);
    set(this.bass.gain, s.bass);
    set(this.mid.gain, s.mid);
    set(this.treble.gain, s.treble);
    set(this.clicks.gain, s.clicks);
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
    src.connect(this.bass);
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
    // 2 ms fade-in: an instant start is a step that sounds like a low thump
    g.gain.setValueAtTime(0.0001, when);
    g.gain.exponentialRampToValueAtTime(gain, when + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, when + len);
    o.connect(g).connect(this.clickFilter);
    o.start(when);
    o.stop(when + len + 0.01);
    this.scheduledClicks++;
  }
}
