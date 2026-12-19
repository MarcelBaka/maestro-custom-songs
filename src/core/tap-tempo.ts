/**
 * Tap tempo: the user taps along with the music. The median interval gives the tempo; when the taps were
 * made while the song played (times on the audio timeline), their average phase gives the grid offset.
 */
export const TAP_RESET_MS = 2000;
export const MIN_TAPS = 4;

export function tapTempo(taps: number[], onAudioTimeline: boolean): { bpm: number; offsetMs?: number } | null {
  if (taps.length < MIN_TAPS) return null;
  const gaps = taps.slice(1).map((t, i) => t - taps[i]!).sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)]!;
  // ignore taps that were doubled or skipped (more than 30% off the median)
  const good = gaps.filter((g) => Math.abs(g - median) <= median * 0.3);
  const beat = good.reduce((s, g) => s + g, 0) / good.length;
  if (!(beat > 150 && beat < 2000)) return null; // 30–400 BPM
  const raw = 60000 / beat;
  const bpm = Math.abs(raw - Math.round(raw)) <= 0.3 ? Math.round(raw) : Math.round(raw * 10) / 10;
  if (!onAudioTimeline) return { bpm };
  const finalBeat = 60000 / bpm;
  // circular mean of the tap phases within one beat
  let sx = 0, sy = 0;
  for (const t of taps) {
    const a = ((t % finalBeat) / finalBeat) * 2 * Math.PI;
    sx += Math.cos(a);
    sy += Math.sin(a);
  }
  const phase = (Math.atan2(sy, sx) / (2 * Math.PI) + 1) % 1;
  return { bpm, offsetMs: Math.round(phase * finalBeat) };
}
