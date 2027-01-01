import { DEFAULT_SOUND, type SoundSettings } from "../core/sound-settings";
import { SongClock, type Loop } from "../core/transport";
import type { Note, Timing } from "../core/types";

/**
 * Web Audio playback. Song position is derived from AudioContext.currentTime (the audio clock, see SongClock),
 * and metronome/hitsound clicks are scheduled ahead on that same clock, so they stay sample-accurate. The A–B
 * loop runs inside the audio node, so jumping back to A leaves no gap and adds no error.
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
  private readonly clock = new SongClock();
  private loop: Loop | null = null;
  /** Up to where clicks are queued, in the clock's unbroken time. */
  private scheduledUntil = 0;
  private timer: number | undefined;
  /** The user wants sound: set while the audio device is still waking up, cleared by pause and stop. */
  private wanted = false;
  private seeks = 0;
  /** Clicks queued on the audio clock that have not sounded yet: dropped when the position jumps. */
  private readonly queued = new Set<OscillatorNode>();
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
    this.clock.durationMs = this.durationMs;
    this.scheduledClicks = 0;
    return this.buffer;
  }

  /** Forgets the song (a new or another project). */
  unload(): void {
    this.stop();
    this.buffer = null;
    this.clock.durationMs = 0;
    this.loop = null;
  }

  positionMs(): number {
    return this.clock.positionAt(this.ctx.currentTime);
  }

  /** Changes whenever the song position jumps: a seek, a stop, or the loop going back to A. */
  get epoch(): string {
    return `${this.seeks}:${this.clock.passesAt(this.ctx.currentTime)}`;
  }

  get looping(): boolean {
    return this.clock.looping;
  }

  /** The A–B loop, or null. While music plays it takes effect at once, without losing the place. */
  setLoop(loop: Loop | null): void {
    if (loop?.fromMs === this.loop?.fromMs && loop?.toMs === this.loop?.toMs) return;
    this.loop = loop;
    if (this.source) {
      this.halt(this.positionMs());
      this.start();
    }
  }

  async play(): Promise<void> {
    if (!this.buffer || this.source) return;
    this.wanted = true;
    if (this.ctx.state !== "running") await this.ctx.resume();
    if (!this.wanted || !this.buffer || this.source) return; // paused, unloaded or started meanwhile
    let at = this.positionMs();
    if (at >= this.durationMs - 1) at = 0;
    // Play with the loop on always plays the loop
    if (this.loop && (at < this.loop.fromMs || at >= this.loop.toMs - 1)) at = this.loop.fromMs;
    this.clock.stop(at);
    this.start();
  }

  /** Starts a new audio node at the current position. */
  private start(): void {
    const at = this.positionMs(), when = this.ctx.currentTime + 0.05;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(this.bass);
    this.clock.start(when, at, this.loop);
    if (this.clock.looping) {
      src.loop = true;
      src.loopStart = this.loop!.fromMs / 1000;
      src.loopEnd = this.loop!.toMs / 1000;
    }
    src.start(when, at / 1000);
    src.onended = () => {
      if (this.source === src) {
        this.wanted = false;
        this.halt(this.durationMs);
        this.onEnded();
      }
    };
    this.source = src;
    this.scheduledUntil = at;
    this.schedule();
    this.timer = window.setInterval(() => this.schedule(), 25);
  }

  pause(): void {
    this.wanted = false;
    if (this.source) this.halt(this.positionMs());
  }

  stop(): void {
    this.wanted = false;
    this.seeks++;
    this.halt(0);
  }

  seek(ms: number): void {
    const was = this.playing;
    this.seeks++;
    this.halt(Math.max(0, Math.min(ms, this.durationMs)));
    if (was && this.positionMs() < this.durationMs - 1) this.start();
    else if (was) {
      this.wanted = false;
      this.onEnded();
    }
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
    for (const o of this.queued) o.disconnect();
    this.queued.clear();
    this.clock.stop(atMs);
  }

  /** Lookahead scheduler: everything up to 120 ms from now is queued on the audio clock, across loop jumps too. */
  private schedule(): void {
    const from = this.scheduledUntil;
    const to = this.clock.linearAt(this.ctx.currentTime) + 120;
    if (to <= from) return;
    const t = this.timing(), beat = 60000 / t.bpm;
    for (const span of this.clock.spans(from, to)) {
      const when = (ms: number) => this.clock.ctxTimeOf(span.linearMs + ms - span.fromMs);
      if (this.metronome) {
        for (let k = Math.ceil((span.fromMs - t.offsetMs) / beat); t.offsetMs + k * beat < span.toMs; k++) {
          const ms = t.offsetMs + k * beat;
          if (ms >= span.fromMs && ms >= 0) this.click(when(ms), k % 4 === 0 ? 1760 : 1100, 0.35);
        }
      }
      if (this.hitsounds) {
        for (const n of this.notes()) {
          if (n.t >= span.fromMs && n.t < span.toMs) this.click(when(n.t), 620 + n.lane * 140, 0.5, 0.05);
        }
      }
    }
    this.scheduledUntil = to;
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
    this.queued.add(o);
    o.onended = () => this.queued.delete(o);
    this.scheduledClicks++;
  }
}
