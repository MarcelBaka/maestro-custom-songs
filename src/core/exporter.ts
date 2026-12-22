import { cleanNote, gameElements } from "./beatmap-io";
import { CustomSongsError, type ValidationIssue } from "./errors";
import { sha256Hex } from "./hash";
import { sortNotes, type ProjectFile } from "./project";
import type { Beatmap, SongManifest } from "./types";
import { MAESTRO_ORIGINAL_TAG } from "./types";
import { validatePackageFiles } from "./validate";
import { buildZip, safeUnzip } from "./zip";

export interface ExportResult {
  fileName: string;
  zip: Uint8Array;
  manifest: SongManifest;
  sha256: string;
}

const enc = new TextEncoder();
const json = (v: unknown) => enc.encode(JSON.stringify(v, null, 2) + "\n");
const PLACEHOLDER_SHA = "0".repeat(64);

function audioExt(path: string): "ogg" | "mp3" | "wav" | undefined {
  const e = path.toLowerCase().split(".").pop();
  return e === "ogg" || e === "mp3" || e === "wav" ? e : undefined;
}

/** File name of the cover inside a package ("cover.png" / "cover.jpg"), or undefined for other formats. */
export function coverFileName(path: string): string | undefined {
  const e = path.toLowerCase().split(".").pop();
  return e === "png" ? "cover.png" : e === "jpg" || e === "jpeg" ? "cover.jpg" : undefined;
}

/**
 * Builds the flat file set of a song package. With audio === null (live validation in the editor)
 * the audio hash is a placeholder and the audio file is not included.
 */
export function buildPackageFiles(project: ProjectFile, audio: Uint8Array | null, includeAudio: boolean, cover: Uint8Array | null = null): { files: Map<string, Uint8Array>; manifest: SongManifest; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  const coverFile = project.cover ? coverFileName(project.cover.path) : undefined;
  if (project.cover && !coverFile) issues.push({ code: "E_SCHEMA", path: "cover", message: `unsupported cover format (use PNG or JPEG): ${project.cover.path}` });
  if (!project.audio) issues.push({ code: "E_MISSING_FILE", path: "audio", message: "the project has no audio file" });
  const ext = project.audio ? audioExt(project.audio.path) : undefined;
  if (project.audio && !ext) issues.push({ code: "E_SCHEMA", path: "audio", message: `unsupported audio format: ${project.audio.path}` });
  const audioFile = `audio.${ext ?? "ogg"}`;
  const manifest: SongManifest = {
    formatVersion: 1,
    id: project.meta.id,
    title: project.meta.title,
    artist: project.meta.artist,
    mapper: project.meta.mapper,
    version: project.meta.version,
    ...(project.meta.description ? { description: project.meta.description } : {}),
    ...(project.meta.tags?.length ? { tags: project.meta.tags } : {}),
    // live validation has no cover bytes: the cover is only declared when it is actually packed
    ...(coverFile && cover ? { cover: coverFile } : {}),
    audio: { file: audioFile, sha256: audio ? sha256Hex(audio) : PLACEHOLDER_SHA, durationMs: Math.floor(project.audio?.durationMs ?? 1) },
    difficulties: project.difficulties.map((d) => ({ id: d.id, name: d.name, file: `${d.id}.beatmap.json`, level: d.level })),
  };
  // a chart read from the game belongs to the game's makers: study it in the editor, never package or share it
  if (project.meta.tags?.includes(MAESTRO_ORIGINAL_TAG)) {
    issues.push({ code: "E_SCHEMA", path: "song.json/tags", message: "this is Maestro's own chart (study copy) — it cannot be exported or shared; start a new project for your own song" });
  }
  const files = new Map<string, Uint8Array>();
  files.set("song.json", json(manifest));
  for (const d of project.difficulties) {
    const bm: Beatmap = {
      formatVersion: 1,
      timing: { ...project.timing },
      notes: sortNotes(d.notes).map(cleanNote),
      ...gameElements(d),
    };
    files.set(`${d.id}.beatmap.json`, json(bm));
  }
  if (includeAudio && audio) files.set(audioFile, audio);
  if (coverFile && cover) files.set(coverFile, cover);
  issues.push(...validatePackageFiles(files, sha256Hex, { requireAudio: includeAudio }).issues);
  return { files, manifest, issues };
}

/** Live validation for the editor: the issues that would block an export. */
export function validateProject(project: ProjectFile): ValidationIssue[] {
  return buildPackageFiles(project, null, false).issues;
}

/**
 * Builds a song package from a project. Validation runs before zipping and again on the produced ZIP
 * (round trip), with the same code the mod manager uses before installing; any issue blocks the export.
 */
export function exportPackage(project: ProjectFile, audioBytes: Uint8Array, opts: { includeAudio: boolean; cover?: Uint8Array | null }): ExportResult {
  const { files, manifest, issues } = buildPackageFiles(project, audioBytes, opts.includeAudio, opts.cover ?? null);
  if (issues.length) throw new CustomSongsError("E_VALIDATION", "export blocked by validation errors", issues);

  const zip = buildZip(files);
  const post = validatePackageFiles(safeUnzip(zip), sha256Hex, { requireAudio: opts.includeAudio });
  if (!post.ok) throw new CustomSongsError("E_VALIDATION", "exported ZIP failed validation", post.issues);

  const fileName = `${manifest.id}-${manifest.version}${opts.includeAudio ? "" : "-noaudio"}.zip`;
  return { fileName, zip, manifest, sha256: sha256Hex(zip) };
}
