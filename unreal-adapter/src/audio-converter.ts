/**
 * Audio for the game: 48 kHz stereo Ogg Vorbis (what the game's SoundWaves contain), with the
 * chart's lead-in silence in front and a short tail. Conversion uses the locally installed ffmpeg;
 * the result is verified by parsing the Ogg stream itself.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

export interface OggInfo {
  channels: number;
  sampleRate: number;
  /** Per-channel samples (granule position of the last page). */
  totalSamples: number;
  durationSec: number;
  pages: number;
}

export class AudioError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AudioError";
  }
}

/** Parses Ogg pages and the Vorbis identification header. */
export function parseOggVorbis(buf: Uint8Array): OggInfo {
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 0;
  let pages = 0;
  let lastGranule = -1n;
  let channels = 0;
  let sampleRate = 0;
  while (pos + 27 <= b.length) {
    if (b.toString("latin1", pos, pos + 4) !== "OggS") throw new AudioError(`Ogg sync lost at byte ${pos}`);
    const granule = b.readBigInt64LE(pos + 6);
    const segments = b[pos + 26]!;
    let body = 0;
    for (let i = 0; i < segments; i++) body += b[pos + 27 + i]!;
    const dataStart = pos + 27 + segments;
    if (pages === 0) {
      // first packet: 0x01 "vorbis" version(4) channels(1) rate(4)
      if (b[dataStart] !== 1 || b.toString("latin1", dataStart + 1, dataStart + 7) !== "vorbis") throw new AudioError("not an Ogg Vorbis stream");
      channels = b[dataStart + 11]!;
      sampleRate = b.readUInt32LE(dataStart + 12);
    }
    if (granule >= 0n) lastGranule = granule;
    pages++;
    pos = dataStart + body;
  }
  if (pos !== b.length) throw new AudioError("trailing bytes after the last Ogg page");
  if (!pages || lastGranule < 0n || !sampleRate) throw new AudioError("empty Ogg stream");
  const totalSamples = Number(lastGranule);
  return { channels, sampleRate, totalSamples, durationSec: totalSamples / sampleRate, pages };
}

export function ffmpegAvailable(ffmpeg = "ffmpeg"): boolean {
  try {
    execFileSync(ffmpeg, ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Converts `input` (any format ffmpeg reads) to 48 kHz stereo Vorbis with `leadInSec` of silence
 * before and `tailSec` after. Deterministic flags strip metadata and encoder timestamps.
 */
export function convertForGame(input: string, output: string, leadInSec: number, tailSec: number, opts: { ffmpeg?: string; quality?: number } = {}): OggInfo {
  const delayMs = Math.round(leadInSec * 1000);
  execFileSync(
    opts.ffmpeg ?? "ffmpeg",
    [
      "-y", "-loglevel", "error", "-i", input,
      "-af", `aresample=48000,aformat=channel_layouts=stereo,adelay=${delayMs}:all=1,apad=pad_dur=${tailSec}`,
      "-ar", "48000", "-ac", "2", "-c:a", "libvorbis", "-q:a", String(opts.quality ?? 5),
      "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact",
      output,
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const info = parseOggVorbis(readFileSync(output));
  if (info.channels !== 2 || info.sampleRate !== 48000) throw new AudioError(`ffmpeg produced ${info.channels} ch @ ${info.sampleRate} Hz, expected 2 @ 48000`);
  return info;
}
