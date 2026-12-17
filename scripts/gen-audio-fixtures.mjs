// Generates synthetic audio fixtures (sine + clicks) with ffmpeg: fixtures/audio/synthetic.{wav,ogg,mp3}
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";

mkdirSync("fixtures/audio", { recursive: true });
const src = ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=2", "-f", "lavfi", "-i", "sine=frequency=1500:sample_rate=44100:duration=2:beep_factor=4"];
const mix = ["-filter_complex", "[0][1]amix=inputs=2:duration=first,volume=0.6", "-ac", "1", "-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact"];
for (const [ext, codec] of [["wav", ["-c:a", "pcm_s16le"]], ["ogg", ["-c:a", "libvorbis", "-q:a", "3"]], ["mp3", ["-c:a", "libmp3lame", "-b:a", "96k"]]]) {
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...src, ...mix, ...codec, `fixtures/audio/synthetic.${ext}`]);
  console.log(`fixtures/audio/synthetic.${ext}`);
}
