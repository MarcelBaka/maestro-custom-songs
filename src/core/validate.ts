import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import type { ErrorObject, ValidateFunction } from "ajv";
import songSchema from "../../schemas/song.schema.json";
import beatmapSchema from "../../schemas/beatmap.schema.json";
import indexSchema from "../../schemas/index.schema.json";
import { result, type ValidationIssue, type ValidationResult } from "./errors";
import type { Beatmap, SongIndex, SongManifest } from "./types";

const ajv = new Ajv2020({ allErrors: true, strict: true });
addFormats(ajv);

const songValidator = ajv.compile(songSchema);
const beatmapValidator = ajv.compile(beatmapSchema);
const indexValidator = ajv.compile(indexSchema);

function schemaIssues(fn: ValidateFunction, value: unknown, prefix: string): ValidationIssue[] {
  if (fn(value)) return [];
  return (fn.errors ?? []).map((e: ErrorObject) => ({
    code: "E_SCHEMA" as const,
    path: `${prefix}${e.instancePath}`,
    message: e.message ?? "schema violation",
  }));
}

export function validateSongManifest(value: unknown, prefix = "song.json"): ValidationResult {
  const issues = schemaIssues(songValidator, value, prefix);
  if (issues.length) return result(issues);
  const m = value as SongManifest;
  const seen = new Set<string>();
  const seenFiles = new Set<string>();
  m.difficulties.forEach((d, i) => {
    if (seen.has(d.id) || seenFiles.has(d.file.toLowerCase())) {
      issues.push({ code: "E_DUPLICATE_DIFFICULTY", path: `${prefix}/difficulties/${i}`, message: `duplicate difficulty ${d.id}` });
    }
    seen.add(d.id);
    seenFiles.add(d.file.toLowerCase());
  });
  return result(issues);
}

/**
 * Validates a beatmap. When audioDurationMs is given, also enforces S3 (no note past the end of the song).
 */
export function validateBeatmap(value: unknown, audioDurationMs?: number, prefix = "beatmap"): ValidationResult {
  const issues = schemaIssues(beatmapValidator, value, prefix);
  if (issues.length) return result(issues);
  const b = value as Beatmap;
  let prev: { t: number; lane: number } | undefined;
  const keys = new Set<string>();
  b.notes.forEach((n, i) => {
    const p = `${prefix}/notes/${i}`;
    if (n.type === "hold" && !(n.durationMs !== undefined && n.durationMs > 0)) {
      issues.push({ code: "E_HOLD_DURATION", path: p, message: "hold note requires durationMs > 0" });
    }
    if (n.accent !== undefined && n.low) {
      issues.push({ code: "E_SCHEMA", path: p, message: "a note cannot be both an accent (both hands) and low" });
    }
    if (n.type === "tap" && n.durationMs !== undefined) {
      issues.push({ code: "E_HOLD_DURATION", path: p, message: "tap note must not have durationMs" });
    }
    if (audioDurationMs !== undefined && n.t + (n.durationMs ?? 0) > audioDurationMs) {
      issues.push({
        code: "E_NOTE_PAST_END",
        path: p,
        message: `note ends at ${n.t + (n.durationMs ?? 0)} ms, song ends at ${audioDurationMs} ms`,
      });
    }
    if (prev && n.t < prev.t) issues.push({ code: "E_NOTES_UNSORTED", path: p, message: "notes must be sorted by t" });
    const k = `${n.t}:${n.lane}`;
    if (keys.has(k)) issues.push({ code: "E_NOTE_DUPLICATE", path: p, message: "duplicate note (t, lane)" });
    keys.add(k);
    prev = n;
  });
  // optional game elements: sorted, inside the song, spans not backwards
  let prevSide = -1;
  (b.sides ?? []).forEach((s, i) => {
    const p = `${prefix}/sides/${i}`;
    if (s.t <= prevSide) issues.push({ code: "E_NOTES_UNSORTED", path: p, message: "side changes must be sorted by t, one per time" });
    if (audioDurationMs !== undefined && s.t > audioDurationMs) issues.push({ code: "E_NOTE_PAST_END", path: p, message: `side change at ${s.t} ms, song ends at ${audioDurationMs} ms` });
    prevSide = s.t;
  });
  let prevDyn = -1;
  (b.dynamics ?? []).forEach((d, i) => {
    const p = `${prefix}/dynamics/${i}`;
    if (d.endT < d.t) issues.push({ code: "E_HOLD_DURATION", path: p, message: "dynamics end before they start" });
    if (d.t < prevDyn) issues.push({ code: "E_NOTES_UNSORTED", path: p, message: "dynamics must be sorted by t" });
    if (audioDurationMs !== undefined && d.endT > audioDurationMs) issues.push({ code: "E_NOTE_PAST_END", path: p, message: `dynamics end at ${d.endT} ms, song ends at ${audioDurationMs} ms` });
    prevDyn = d.t;
  });
  let prevCue = -1;
  (b.cues ?? []).forEach((c, i) => {
    const p = `${prefix}/cues/${i}`;
    if (c.t <= prevCue) issues.push({ code: "E_NOTES_UNSORTED", path: p, message: "cues must be sorted by t, one per time" });
    if (audioDurationMs !== undefined && c.t > audioDurationMs) issues.push({ code: "E_NOTE_PAST_END", path: p, message: `cue at ${c.t} ms, song ends at ${audioDurationMs} ms` });
    prevCue = c.t;
  });
  return result(issues);
}

export function validateIndex(value: unknown): ValidationResult {
  return result(schemaIssues(indexValidator, value, "index.json"));
}

export interface ParsedPackage {
  manifest: SongManifest;
  beatmaps: Map<string, Beatmap>;
  hasAudio: boolean;
}

export interface PackageValidation extends ValidationResult {
  parsed?: ParsedPackage;
}

function parseJson(bytes: Uint8Array | undefined, name: string, issues: ValidationIssue[]): unknown {
  if (!bytes) {
    issues.push({ code: "E_MISSING_FILE", path: name, message: `${name} missing` });
    return undefined;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (e) {
    issues.push({ code: "E_SCHEMA", path: name, message: `invalid JSON: ${(e as Error).message}` });
    return undefined;
  }
}

/**
 * Validates the full set of files of a flat song package (rules S1–S5).
 * `files` keys are plain file names. `sha256` is injected so this module stays free of Node APIs.
 */
export function validatePackageFiles(
  files: Map<string, Uint8Array>,
  sha256: (data: Uint8Array) => string,
  opts: { requireAudio?: boolean } = {},
): PackageValidation {
  const issues: ValidationIssue[] = [];
  const raw = parseJson(files.get("song.json"), "song.json", issues);
  if (raw === undefined) return result(issues);
  const mv = validateSongManifest(raw);
  if (!mv.ok) return result(mv.issues);
  const manifest = raw as SongManifest;

  const beatmaps = new Map<string, Beatmap>();
  for (const d of manifest.difficulties) {
    const bRaw = parseJson(files.get(d.file), d.file, issues);
    if (bRaw === undefined) continue;
    const bv = validateBeatmap(bRaw, manifest.audio.durationMs, d.file);
    issues.push(...bv.issues);
    if (bv.ok) beatmaps.set(d.id, bRaw as Beatmap);
  }
  if (manifest.cover && !files.has(manifest.cover)) {
    issues.push({ code: "E_MISSING_FILE", path: manifest.cover, message: "cover missing" });
  }

  const audio = files.get(manifest.audio.file);
  if (audio) {
    if (sha256(audio) !== manifest.audio.sha256) {
      issues.push({ code: "E_AUDIO_HASH", path: manifest.audio.file, message: "audio SHA-256 does not match song.json" });
    }
  } else if (opts.requireAudio) {
    issues.push({ code: "E_MISSING_FILE", path: manifest.audio.file, message: "audio file missing" });
  }
  const r = result(issues);
  return r.ok ? { ...r, parsed: { manifest, beatmaps, hasAudio: !!audio } } : r;
}
