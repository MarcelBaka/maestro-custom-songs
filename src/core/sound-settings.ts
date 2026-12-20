/**
 * Listening settings for the editor (stored in the app, not in projects or packages): they only change what
 * you hear while mapping, never the exported audio.
 */
export interface SoundSettings {
  /** Music volume, 0..1. */
  music: number;
  /** Equaliser gains in dB, -12..+12: low shelf at 150 Hz, peak at 1 kHz, high shelf at 4 kHz. */
  bass: number;
  mid: number;
  treble: number;
  /** Volume of the metronome and note clicks, 0..1. */
  clicks: number;
}

/** Bass starts reduced: full-range playback of orchestral recordings was reported as too boomy. */
export const DEFAULT_SOUND: SoundSettings = { music: 0.9, bass: -6, mid: 0, treble: 0, clicks: 0.5 };

export const EQ_LIMIT_DB = 12;

const num = (v: unknown, lo: number, hi: number, fallback: number): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

/** Accepts anything (e.g. stored JSON) and returns valid settings, falling back to the defaults per field. */
export function sanitizeSound(v: unknown): SoundSettings {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return {
    music: num(o.music, 0, 1, DEFAULT_SOUND.music),
    bass: num(o.bass, -EQ_LIMIT_DB, EQ_LIMIT_DB, DEFAULT_SOUND.bass),
    mid: num(o.mid, -EQ_LIMIT_DB, EQ_LIMIT_DB, DEFAULT_SOUND.mid),
    treble: num(o.treble, -EQ_LIMIT_DB, EQ_LIMIT_DB, DEFAULT_SOUND.treble),
    clicks: num(o.clicks, 0, 1, DEFAULT_SOUND.clicks),
  };
}

/** Text for a slider value: "+3 dB", "-6 dB", "80%". */
export function formatSound(key: keyof SoundSettings, value: number): string {
  if (key === "music" || key === "clicks") return `${Math.round(value * 100)}%`;
  return `${value > 0 ? "+" : ""}${Math.round(value)} dB`;
}
