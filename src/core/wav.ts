/** Synthetic 16-bit PCM WAV generator and parser (used for tests and fixtures). */
export function makeSineWav(opts: { durationMs: number; freq?: number; sampleRate?: number; clickBpm?: number }): Uint8Array {
  const sr = opts.sampleRate ?? 22050;
  const n = Math.round((sr * opts.durationMs) / 1000);
  const buf = new Uint8Array(44 + n * 2);
  const dv = new DataView(buf.buffer);
  const w = (o: number, s: string) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF");
  dv.setUint32(4, 36 + n * 2, true);
  w(8, "WAVE");
  w(12, "fmt ");
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, sr, true);
  dv.setUint32(28, sr * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  w(36, "data");
  dv.setUint32(40, n * 2, true);
  const freq = opts.freq ?? 440;
  const beat = opts.clickBpm ? (60 / opts.clickBpm) * sr : 0;
  for (let i = 0; i < n; i++) {
    let v = 0.25 * Math.sin((2 * Math.PI * freq * i) / sr);
    if (beat && i % Math.round(beat) < sr * 0.02) v += 0.5 * Math.sin((2 * Math.PI * 1500 * i) / sr);
    dv.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 32767, true);
  }
  return buf;
}

export function wavDurationMs(buf: Uint8Array): number | undefined {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const tag = (o: number) => String.fromCharCode(buf[o]!, buf[o + 1]!, buf[o + 2]!, buf[o + 3]!);
  if (buf.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return undefined;
  let off = 12;
  let byteRate = 0;
  while (off + 8 <= buf.length) {
    const id = tag(off);
    const size = dv.getUint32(off + 4, true);
    if (id === "fmt ") byteRate = dv.getUint32(off + 16, true);
    if (id === "data" && byteRate) return Math.floor((size * 1000) / byteRate);
    off += 8 + size + (size & 1);
  }
  return undefined;
}
