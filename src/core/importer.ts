import { CustomSongsError } from "./errors";
import { sortNotes, type ProjectFile } from "./project";
import type { Note } from "./types";
import { validatePackageFiles } from "./validate";

export interface ImportedSong {
  /** Editor project rebuilt from song.json and the beatmaps; audio.path is the package's audio file name. */
  project: ProjectFile;
  /** Name of the audio file inside the package, or null for a package without audio. */
  audioFile: string | null;
  /** Name of the cover image inside the package, or null. */
  coverFile: string | null;
  /** Things the editor changes when it opens the package (it keeps one tempo for all difficulties). */
  warnings: string[];
}

/**
 * Turns a flat song package (an exported ZIP or an installed CustomSongs/<id>/ folder) back into an editor
 * project. The package is validated with the same rules as export and install (S1–S5); an invalid package
 * is refused instead of being half-imported. Note times are absolute ms, so they stay exact even when the
 * difficulties used different timing.
 */
export function projectFromPackage(files: Map<string, Uint8Array>, sha256: (data: Uint8Array) => string): ImportedSong {
  const v = validatePackageFiles(files, sha256, { requireAudio: false });
  if (!v.ok || !v.parsed) throw new CustomSongsError("E_VALIDATION", "the song package is not valid", v.issues);
  const { manifest, beatmaps, hasAudio } = v.parsed;

  const first = beatmaps.get(manifest.difficulties[0]!.id)!;
  const warnings: string[] = [];
  for (const d of manifest.difficulties.slice(1)) {
    const t = beatmaps.get(d.id)!.timing;
    if (t.bpm !== first.timing.bpm || t.offsetMs !== first.timing.offsetMs || t.snap !== first.timing.snap) {
      warnings.push(`"${d.name}" used different timing (${t.bpm} BPM, offset ${t.offsetMs} ms); the editor shows it on the grid of "${manifest.difficulties[0]!.name}" — note times are unchanged`);
    }
  }

  const copyNote = (n: Note): Note => (n.type === "hold" ? { t: n.t, lane: n.lane, type: "hold", durationMs: n.durationMs } : { t: n.t, lane: n.lane, type: "tap" });
  const project: ProjectFile = {
    formatVersion: 1,
    meta: {
      id: manifest.id,
      title: manifest.title,
      artist: manifest.artist,
      mapper: manifest.mapper,
      version: manifest.version,
      ...(manifest.description ? { description: manifest.description } : {}),
      ...(manifest.tags?.length ? { tags: [...manifest.tags] } : {}),
    },
    audio: { path: manifest.audio.file, durationMs: manifest.audio.durationMs, sha256: manifest.audio.sha256 },
    timing: { ...first.timing },
    difficulties: manifest.difficulties.map((d) => ({ id: d.id, name: d.name, level: d.level, notes: sortNotes(beatmaps.get(d.id)!.notes.map(copyNote)) })),
    ...(manifest.cover ? { cover: { path: manifest.cover } } : {}),
  };
  return { project, audioFile: hasAudio ? manifest.audio.file : null, coverFile: manifest.cover ?? null, warnings };
}
