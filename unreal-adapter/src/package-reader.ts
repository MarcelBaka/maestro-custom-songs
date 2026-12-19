/**
 * Reads a song for the adapter through the same validation as the editor and the mod manager
 * (schemas + rules S1–S5). Accepts an exported ZIP or an installed CustomSongs/<id>/ folder;
 * installed folders must be managed by the app (receipt check is done by the manager, not here).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { CustomSongsError } from "../../src/core/errors";
import { sha256Hex } from "../../src/core/hash";
import type { Beatmap, SongManifest } from "../../src/core/types";
import { validatePackageFiles } from "../../src/core/validate";
import { safeUnzip, unsafeEntryReason } from "../../src/core/zip";

export interface SongInput {
  manifest: SongManifest;
  beatmaps: Map<string, Beatmap>;
  audio: Uint8Array;
  audioFile: string;
  cover?: Uint8Array;
  source: string;
}

export function readSong(source: string): SongInput {
  let files: Map<string, Uint8Array>;
  if (statSync(source).isDirectory()) {
    files = new Map();
    for (const e of readdirSync(source, { withFileTypes: true })) {
      if (!e.isFile() || e.name.startsWith(".") || unsafeEntryReason(e.name)) continue;
      files.set(e.name, new Uint8Array(readFileSync(join(source, e.name))));
    }
  } else {
    files = safeUnzip(new Uint8Array(readFileSync(source)));
  }
  const v = validatePackageFiles(files, sha256Hex, { requireAudio: true });
  if (!v.ok || !v.parsed) {
    throw new CustomSongsError(v.issues.some((i) => i.code === "E_MISSING_FILE" && /audio/.test(i.message)) ? "E_AUDIO_REQUIRED" : "E_VALIDATION", `song ${source} is not valid for building`, v.issues);
  }
  const m = v.parsed.manifest;
  return { manifest: m, beatmaps: v.parsed.beatmaps, audio: files.get(m.audio.file)!, audioFile: m.audio.file, cover: m.cover ? files.get(m.cover) : undefined, source };
}
