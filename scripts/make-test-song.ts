/**
 * Fixture mcs_test_001 (UNREAL_INTEGRATION.md stage C): 40 s of original synthetic audio at 120 BPM,
 * Easy, alternating Down (lane 0) / Up (lane 3) taps every second from 2 s to 38 s.
 * Exported through the app's normal exporter (real SHA-256s):
 *   npx tsx scripts/make-test-song.ts [out/mcs_test_001-1.0.0.zip]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { exportPackage } from "../src/core/exporter";
import { sha256Hex } from "../src/core/hash";
import { newProject } from "../src/core/project";
import type { Note } from "../src/core/types";
import { makeSineWav } from "../src/core/wav";

const out = process.argv[2] ?? "out/mcs_test_001-1.0.0.zip";
const durationMs = 40_000;
const audio = makeSineWav({ durationMs, freq: 330, sampleRate: 44100, clickBpm: 120 });
const notes: Note[] = [];
for (let t = 2000, i = 0; t <= 38_000; t += 1000, i++) notes.push({ t, lane: i % 2 === 0 ? 0 : 3, type: "tap" });
const p = newProject();
p.meta = { id: "mcs_test_001", title: "Custom Song Test", artist: "MCS Test Generator", mapper: "Maestro Custom Songs", version: "1.0.0", tags: ["test"] };
p.audio = { path: "audio.wav", durationMs, sha256: sha256Hex(audio) };
p.timing = { bpm: 120, offsetMs: 0, snap: 4 };
p.difficulties = [{ id: "easy", name: "Easy", level: 1, notes }];
const r = exportPackage(p, audio, { includeAudio: true });
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, r.zip);
console.log(`${out}  sha256=${r.sha256}  notes=${notes.length}`);
