import { CustomSongsError, type ValidationIssue } from "./errors";
import { sha256Hex } from "./hash";
import { sortNotes, type ProjectFile } from "./project";
import type { Beatmap, SongManifest } from "./types";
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

/**
 * Builds the flat file set of a song package. With audio === null (live validation in the editor)
 * the audio hash is a placeholder and the audio file is not included.
 */
export function buildPackageFiles(project: ProjectFile, audio: Uint8Array | null, includeAudio: boolean): { files: Map<string, Uint8Array>; manifest: SongManifest; issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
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
    audio: { file: audioFile, sha256: audio ? sha256Hex(audio) : PLACEHOLDER_SHA, durationMs: Math.floor(project.audio?.durationMs ?? 1) },
    difficulties: project.difficulties.map((d) => ({ id: d.id, name: d.name, file: `${d.id}.beatmap.json`, level: d.level })),
  };
  const files = new Map<string, Uint8Array>();
  files.set("song.json", json(manifest));
  for (const d of project.difficulties) {
    const bm: Beatmap = {
      formatVersion: 1,
      timing: { ...project.timing },
      notes: sortNotes(d.notes).map((n) => (n.type === "hold" ? { t: n.t, lane: n.lane, type: n.type, durationMs: n.durationMs as number } : { t: n.t, lane: n.lane, type: n.type })),
    };
    files.set(`${d.id}.beatmap.json`, json(bm));
  }
  if (includeAudio && audio) files.set(audioFile, audio);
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
export function exportPackage(project: ProjectFile, audioBytes: Uint8Array, opts: { includeAudio: boolean }): ExportResult {
  const { files, manifest, issues } = buildPackageFiles(project, audioBytes, opts.includeAudio);
  if (issues.length) throw new CustomSongsError("E_VALIDATION", "export blocked by validation errors", issues);

  const zip = buildZip(files);
  const post = validatePackageFiles(safeUnzip(zip), sha256Hex, { requireAudio: opts.includeAudio });
  if (!post.ok) throw new CustomSongsError("E_VALIDATION", "exported ZIP failed validation", post.issues);

  const fileName = `${manifest.id}-${manifest.version}${opts.includeAudio ? "" : "-noaudio"}.zip`;
  return { fileName, zip, manifest, sha256: sha256Hex(zip) };
}
