import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256Hex } from "../src/core/hash";
import { newProject, type ProjectFile } from "../src/core/project";
import { makeSineWav } from "../src/core/wav";

export function tempDir(name = "mcs-"): string {
  return mkdtempSync(join(tmpdir(), name));
}

export function sampleProject(opts: { id?: string; version?: string; durationMs?: number; freq?: number } = {}): { project: ProjectFile; audio: Uint8Array } {
  const durationMs = opts.durationMs ?? 4000;
  const audio = makeSineWav({ durationMs, freq: opts.freq ?? 440, sampleRate: 8000, clickBpm: 120 });
  const p = newProject();
  p.meta = { id: opts.id ?? "synth.test-song", title: "Syntetyczny utwór – Żółć", artist: "Generator", mapper: "Test", version: opts.version ?? "1.0.0", tags: ["test"] };
  p.audio = { path: "audio.wav", durationMs, sha256: sha256Hex(audio) };
  p.timing = { bpm: 120, offsetMs: 0, snap: 4 };
  p.difficulties = [
    {
      id: "normal",
      name: "Normal",
      level: 4,
      notes: [
        { t: 1000, lane: 2, type: "tap" },
        { t: 0, lane: 0, type: "tap" },
        { t: 500, lane: 1, type: "hold", durationMs: 250 },
      ],
    },
    { id: "hard", name: "Hard", level: 8, notes: [{ t: 250, lane: 3, type: "tap" }] },
  ];
  return { project: p, audio };
}
