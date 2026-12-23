/**
 * Child process that builds the custom songs pak, so the Electron main process stays responsive.
 * Started with ELECTRON_RUN_AS_NODE=1; talks over process.send / process.on("message").
 */
import { buildForApp, type SongCandidate } from "../../unreal-adapter/src/song-builder";
import { getProfile } from "../../unreal-adapter/src/gesture-mapper";
import type { EnsembleId } from "../core/ensemble";
import type { OrchestraMode } from "../../unreal-adapter/src/asset-generator";

export interface WorkerRequest {
  pakDir: string;
  candidates: SongCandidate[];
  profileId: string;
  outDir: string;
  orchestra?: OrchestraMode;
  ensembles?: Record<string, EnsembleId>;
  ffmpeg?: string;
}

process.on("message", (req: WorkerRequest) => {
  try {
    const res = buildForApp({
      pakDir: req.pakDir,
      candidates: req.candidates,
      profile: getProfile(req.profileId),
      outDir: req.outDir,
      orchestra: req.orchestra,
      ensembles: req.ensembles,
      ffmpeg: req.ffmpeg,
      onProgress: (step, done, total) => process.send?.({ type: "progress", step, done, total }),
    });
    process.send?.({ type: "result", result: res }, () => process.exit(0));
  } catch (e) {
    process.send?.({ type: "result", result: { ok: false, checks: [], error: (e as Error).message } }, () => process.exit(1));
  }
});
