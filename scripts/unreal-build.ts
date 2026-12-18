/**
 * Stage C — build a local test pak into a staging folder (never into the game):
 *   npx tsx scripts/unreal-build.ts "D:\Steam\steamapps\common\Maestro" out/mcs_test_001-1.0.0.zip [more.zip|CustomSongs/<id>] [--out out/unreal-build]
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fingerprintBuild, matchProfile, resolveLayout } from "../unreal-adapter/src/game-detector";
import { GameAssets } from "../unreal-adapter/src/game-assets";
import { getProfile } from "../unreal-adapter/src/gesture-mapper";
import { buildCustomSongsPak } from "../unreal-adapter/src/pak-builder";
import { validatePak } from "../unreal-adapter/src/validator";

async function main() {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf("--out");
  const outDir = outIdx >= 0 ? args[outIdx + 1]! : "out/unreal-build";
  const positional = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--out");
  const [root, ...songs] = positional;
  if (!root || !songs.length) throw new Error("usage: unreal-build <Maestro install> <song.zip|folder>... [--out dir]");
  const fp = await fingerprintBuild(root);
  const build = matchProfile(fp);
  if (!build) throw new Error(`unknown Maestro build (Steam ${fp.steamBuildId}, exe ${fp.exeSha256}); refusing to build for an unprofiled game`);
  const profile = getProfile(build.gestureProfile);
  const { pakDir } = resolveLayout(root);
  const res = buildCustomSongsPak({ pakDir, songSources: songs, profile, outDir });
  const validation = validatePak(res.pakPath, new GameAssets(pakDir), profile, res.catalog.added);
  const report = {
    generatedAt: new Date().toISOString(),
    status: validation.ok ? "BUILT — NOT_TESTED_IN_GAME" : "BUILD_FAILED",
    game: { steamBuildId: fp.steamBuildId, exeSha256: fp.exeSha256, profile: build.status, gestureProfile: profile.id, gestureProfileStatus: profile.status },
    pak: { path: res.pakPath, sha256: res.pakSha256, size: res.pakSize, intendedLocation: "WindowsNoEditor/Maestro/Content/Paks/~mods/" },
    songs: res.songs,
    catalog: res.catalog,
    validation,
  };
  writeFileSync(join(outDir, "build-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: report.status, pak: res.pakPath, sha256: res.pakSha256, size: res.pakSize, files: validation.files, packages: validation.packages, tracks: validation.tracks, errors: validation.errors, warnings: validation.warnings }, null, 1));
  if (!validation.ok) process.exitCode = 1;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
