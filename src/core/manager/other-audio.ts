import { CustomSongsError } from "../errors";
import { sha256Hex } from "../hash";
import type { SongManifest } from "../types";
import { validatePackageFiles } from "../validate";

/**
 * A different file of the same song (SPEC §5.5). Shared maps come without the music, and nobody but the mapper
 * has the exact file, so a file with another hash is accepted when its length fits the map and the user confirms.
 */
export const AUDIO_LENGTH_TOLERANCE_MS = 2000;

/** How the manager may accept a file that is not the mapper's own. Without it only the exact file is accepted. */
export interface OtherAudio {
  /** Decoded length in ms (the app measures it with the decoder the editor uses, so it compares with `durationMs`). */
  measure(audio: Uint8Array): Promise<number>;
  /** Asked when the file fits, before anything is written; false cancels. */
  confirm(q: { title: string; durationMs: number; expectedMs: number }): Promise<boolean>;
}

export interface OwnAudio {
  bytes: Uint8Array;
  durationMs: number;
  ext: string;
}

/** 222100 → "3:42.1" */
export function formatLength(ms: number): string {
  const tenths = Math.floor(ms / 100);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, "0")}.${tenths % 10}`;
}

export function audioExtension(path: string): string {
  const ext = path.toLowerCase().split(".").pop() ?? "";
  if (ext !== "ogg" && ext !== "mp3" && ext !== "wav") throw new CustomSongsError("E_VALIDATION", "choose an OGG, MP3 or WAV file");
  return ext;
}

/** Files of a song with its audio added under the name the manifest gives. */
export function withExactAudio(files: Map<string, Uint8Array>, manifest: SongManifest, audio: Uint8Array): Map<string, Uint8Array> {
  return new Map(files).set(manifest.audio.file, audio);
}

/**
 * Files of a song with `own` in place of the audio the package asked for. song.json gets the name, hash and real
 * length of that file, so every reader (validators, pak build, Unity runtime) sees an ordinary complete song.
 * Throws E_NOTE_PAST_END when the map goes on after the end of the file.
 */
export function withOwnAudio(files: Map<string, Uint8Array>, manifest: SongManifest, own: OwnAudio): Map<string, Uint8Array> {
  const durationMs = Math.floor(own.durationMs);
  const file = manifest.audio.file.replace(/\.[^.]+$/, `.${own.ext}`);
  const { previewStartMs, ...audio } = manifest.audio;
  const local: SongManifest = {
    ...manifest,
    audio: { ...audio, file, sha256: sha256Hex(own.bytes), durationMs, ...(previewStartMs !== undefined && previewStartMs < durationMs ? { previewStartMs } : {}) },
  };
  const replaced = new Set([manifest.audio.file.toLowerCase(), file.toLowerCase()]);
  const out = new Map([...files].filter(([name]) => !replaced.has(name.toLowerCase())));
  out.set("song.json", new TextEncoder().encode(JSON.stringify(local, null, 2) + "\n"));
  out.set(file, own.bytes);
  const v = validatePackageFiles(out, sha256Hex, { requireAudio: true });
  if (v.issues.some((i) => i.code === "E_NOTE_PAST_END")) {
    throw new CustomSongsError("E_NOTE_PAST_END", `this file ends at ${formatLength(durationMs)}, but the map goes on after that — choose a recording that is not cut short`);
  }
  if (!v.ok) throw new CustomSongsError("E_VALIDATION", "the song cannot be used with this file", v.issues);
  return out;
}

/** Measures the file, checks it against the map and asks the user. Writes nothing. */
export async function acceptOtherAudio(files: Map<string, Uint8Array>, manifest: SongManifest, bytes: Uint8Array, ext: string, other: OtherAudio): Promise<OwnAudio> {
  const durationMs = Math.floor(await other.measure(bytes));
  if (!(durationMs > 0)) throw new CustomSongsError("E_VALIDATION", "this file could not be read as music");
  const expectedMs = manifest.audio.durationMs;
  if (Math.abs(durationMs - expectedMs) > AUDIO_LENGTH_TOLERANCE_MS) {
    throw new CustomSongsError(
      "E_AUDIO_LENGTH",
      `this file is ${formatLength(durationMs)} long, but the map was made for a recording of ${formatLength(expectedMs)} — it is probably another version of the song; choose one of the same length (within ${AUDIO_LENGTH_TOLERANCE_MS / 1000} s)`,
      [],
      { durationMs, expectedMs },
    );
  }
  const own: OwnAudio = { bytes, durationMs, ext };
  withOwnAudio(files, manifest, own); // the map must end inside this file
  if (!(await other.confirm({ title: manifest.title, durationMs, expectedMs }))) throw new CustomSongsError("E_CANCELLED", "cancelled — nothing was changed");
  return own;
}
