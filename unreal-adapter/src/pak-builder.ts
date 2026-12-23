/**
 * Builds one local pak from validated songs: chart IR → game assets → catalog overlay → pak, written to
 * a staging folder only. Publishing into the game folder is a separate, explicit step (stage D/E).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { convertForGame } from "./audio-converter";
import { assetNameFor, GAME_SLOTS, generateSong, type GameSlot, type GeneratedSong, type OrchestraMode, type SongForGame } from "./asset-generator";
import { buildCatalogOverlay } from "./catalog-builder";
import { convertChart, type ChartIR } from "./chart-converter";
import { GameAssets } from "./game-assets";
import type { GestureProfile } from "./gesture-mapper";
import { readSong, type SongInput } from "./package-reader";
import { buildPak } from "./pak/writer";
import type { EnsembleId } from "../../src/core/ensemble";
import { sha256Hex } from "../../src/core/hash";

export const DEFAULT_PAK_NAME = "MaestroCustomSongs_P.pak";

export interface BuildResult {
  pakPath: string;
  pakSha256: string;
  pakSize: number;
  songs: Array<{ id: string; title: string; assetName: string; track: string; slots: Record<GameSlot, string>; notes: number; orchestra: OrchestraMode; ensemble: EnsembleId; cover: "package" | "procedural"; externalReferences: string[] }>;
  catalog: { originalEntries: number; added: string[] };
}

/** Lowest level → Easy … highest → Expert; with fewer than 4 charts, neighbouring slots share one. */
export function assignSlots(difficulties: Array<{ id: string; level: number }>): Record<GameSlot, string> {
  const sorted = [...difficulties].sort((a, b) => a.level - b.level || a.id.localeCompare(b.id));
  if (!sorted.length) throw new Error("song has no difficulties");
  return Object.fromEntries(GAME_SLOTS.map((s, i) => [s, sorted[Math.floor((i * sorted.length) / GAME_SLOTS.length)]!.id])) as Record<GameSlot, string>;
}

function songForGame(input: SongInput, profile: GestureProfile, workDir: string, ffmpeg?: string, orchestra?: OrchestraMode, ensemble?: EnsembleId): SongForGame {
  const m = input.manifest;
  const slots = assignSlots(m.difficulties);
  const timings = new Set(m.difficulties.map((d) => JSON.stringify(input.beatmaps.get(d.id)!.timing.bpm)));
  if (timings.size !== 1) throw new Error(`${m.id}: difficulties use different BPM; one audio track needs one count-in`);
  const irs = new Map<string, ChartIR>();
  for (const d of m.difficulties) irs.set(d.id, convertChart(input.beatmaps.get(d.id)!, m.audio.durationMs, profile));
  const first = irs.get(slots.Easy)!;
  // the staged source must not share a path with the converted output: for .ogg input both would be
  // <id>.ogg, and ffmpeg refuses to write its own input ("cannot edit existing files in-place")
  const src = join(workDir, `${m.id}.source${extname(input.audioFile)}`);
  writeFileSync(src, input.audio);
  const out = join(workDir, `${m.id}.ogg`);
  const tailSec = 2;
  const oggInfo = convertForGame(src, out, first.leadInSec, tailSec, { ffmpeg });
  // charts and audio must describe the same timeline
  for (const ir of irs.values()) {
    if (Math.abs(ir.leadInSec - first.leadInSec) > 1e-9) throw new Error(`${m.id}: lead-in differs between difficulties`);
    if (Math.abs(ir.totalDurationSec - oggInfo.durationSec) > 0.1) throw new Error(`${m.id}: audio is ${oggInfo.durationSec.toFixed(3)} s, chart expects ${ir.totalDurationSec.toFixed(3)} s`);
  }
  return {
    id: m.id,
    title: m.title,
    artist: m.artist,
    mapper: m.mapper,
    version: m.version,
    slots: Object.fromEntries(GAME_SLOTS.map((s) => [s, { ir: irs.get(slots[s])!, sourceDifficulty: slots[s] }])) as SongForGame["slots"],
    ogg: new Uint8Array(readFileSync(out)),
    oggInfo,
    cover: input.cover,
    orchestra,
    ensemble,
    ffmpeg,
  };
}

export function buildCustomSongsPak(opts: {
  pakDir: string;
  songSources: string[];
  profile: GestureProfile;
  outDir: string;
  pakName?: string;
  ffmpeg?: string;
  orchestra?: OrchestraMode;
  /** Performers by song id; songs without an entry keep the default orchestra. */
  ensembles?: Record<string, EnsembleId>;
  onProgress?: (step: string, done: number, total: number) => void;
}): BuildResult {
  const g = new GameAssets(opts.pakDir);
  const work = mkdtempSync(join(tmpdir(), "mcs-unreal-build-"));
  try {
    const inputs = opts.songSources.map(readSong);
    const ids = new Set<string>();
    for (const s of inputs) {
      if (ids.has(s.manifest.id)) throw new Error(`song ${s.manifest.id} given twice`);
      ids.add(s.manifest.id);
    }
    // asset-name collisions are detected before any work (ids differing only in punctuation/case)
    const assetNames = new Map<string, string>();
    for (const s of inputs) {
      const a = assetNameFor(s.manifest.id).toLowerCase();
      if (assetNames.has(a)) throw new Error(`songs ${assetNames.get(a)} and ${s.manifest.id} map to the same asset name ${a}`);
      assetNames.set(a, s.manifest.id);
    }
    const generated: GeneratedSong[] = [];
    const total = inputs.length + 2;
    let done = 0;
    for (const input of inputs) {
      opts.onProgress?.(`audio + assets: ${input.manifest.id}`, done, total);
      const gs = generateSong(g, songForGame(input, opts.profile, work, opts.ffmpeg, opts.orchestra, opts.ensembles?.[input.manifest.id]));
      done++;
      generated.push(gs);
    }
    opts.onProgress?.("catalog overlay", done, total);
    const catalog = buildCatalogOverlay(g, generated.map((s) => s.trackObjectPath));
    done++;
    opts.onProgress?.("pak", done, total);
    const files = [...generated.flatMap((s) => [...s.files]), ...catalog.files].map(([path, data]) => ({ path, data }));
    const pakName = opts.pakName ?? DEFAULT_PAK_NAME;
    const pak = buildPak(files, { pakFileName: pakName });
    mkdirSync(opts.outDir, { recursive: true });
    const pakPath = join(opts.outDir, pakName);
    writeFileSync(pakPath, pak);
    return {
      pakPath,
      pakSha256: sha256Hex(pak),
      pakSize: pak.length,
      songs: generated.map((gs, i) => {
        const sfg = inputs[i]!;
        const slots = assignSlots(sfg.manifest.difficulties);
        const notes = sfg.beatmaps.get(slots.Easy)!.notes.length;
        return { id: gs.id, title: sfg.manifest.title, assetName: gs.assetName, track: gs.trackObjectPath, slots, notes, orchestra: gs.orchestra, ensemble: gs.ensemble, cover: gs.cover, externalReferences: gs.externalReferences };
      }),
      catalog: { originalEntries: catalog.originalEntries.length, added: catalog.addedEntries },
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
