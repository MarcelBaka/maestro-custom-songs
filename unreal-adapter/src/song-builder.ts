/**
 * Builds the pak for the app: checks every installed song first (so one unsupported song does not block
 * the others), then builds the eligible ones and validates the result.
 */
import { join } from "node:path";
import type { EnsembleId } from "../../src/core/ensemble";
import type { OrchestraMode } from "./asset-generator";
import { convertChart, ConversionError } from "./chart-converter";
import { GameAssets } from "./game-assets";
import type { GestureProfile } from "./gesture-mapper";
import { readSong } from "./package-reader";
import { buildCustomSongsPak, DEFAULT_PAK_NAME, type BuildResult } from "./pak-builder";
import { validatePak, type ValidationReport } from "./validator";

export interface SongCandidate {
  id: string;
  dir: string;
}

export interface SongCheck {
  id: string;
  ok: boolean;
  reason?: string;
}

export interface AppBuildResult {
  ok: boolean;
  checks: SongCheck[];
  build?: BuildResult;
  validation?: ValidationReport;
  error?: string;
}

export function checkSong(c: SongCandidate, profile: GestureProfile): SongCheck {
  try {
    const s = readSong(c.dir);
    for (const d of s.manifest.difficulties) convertChart(s.beatmaps.get(d.id)!, s.manifest.audio.durationMs, profile);
    return { id: c.id, ok: true };
  } catch (e) {
    const msg = e instanceof ConversionError ? e.message : (e as Error).message;
    return { id: c.id, ok: false, reason: msg.split("\n").slice(0, 4).join(" ") };
  }
}

export function buildForApp(opts: {
  pakDir: string;
  candidates: SongCandidate[];
  profile: GestureProfile;
  outDir: string;
  orchestra?: OrchestraMode;
  ensembles?: Record<string, EnsembleId>;
  ffmpeg?: string;
  onProgress?: (step: string, done: number, total: number) => void;
}): AppBuildResult {
  const checks = opts.candidates.map((c) => checkSong(c, opts.profile));
  const ok = opts.candidates.filter((c, i) => checks[i]!.ok);
  if (!ok.length) return { ok: false, checks, error: "no song can be built (see per-song reasons)" };
  try {
    const build = buildCustomSongsPak({ pakDir: opts.pakDir, songSources: ok.map((c) => c.dir), profile: opts.profile, outDir: opts.outDir, pakName: DEFAULT_PAK_NAME, ffmpeg: opts.ffmpeg, orchestra: opts.orchestra, ensembles: opts.ensembles, onProgress: opts.onProgress });
    opts.onProgress?.("validation", 1, 1);
    const validation = validatePak(join(opts.outDir, DEFAULT_PAK_NAME), new GameAssets(opts.pakDir), opts.profile, build.catalog.added);
    return { ok: validation.ok, checks, build, validation, error: validation.ok ? undefined : "validation failed" };
  } catch (e) {
    return { ok: false, checks, error: (e as Error).message };
  }
}
