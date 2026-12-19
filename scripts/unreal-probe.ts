/**
 * Stage A — read-only probe of a local Maestro install. Writes metadata only (no game data):
 *   npx tsx scripts/unreal-probe.ts "D:\Steam\steamapps\common\Maestro" [--hash-paks] [--out out/unreal-probe.json]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fingerprintBuild, matchProfile, resolveLayout } from "../unreal-adapter/src/game-detector";
import { describeCatalog } from "../unreal-adapter/src/catalog-probe";

async function main() {
  const args = process.argv.slice(2);
  const root = args.find((a) => !a.startsWith("--")) ?? process.env.MAESTRO_INSTALL_DIR;
  if (!root) throw new Error("usage: unreal-probe <Maestro install folder> [--hash-paks] [--out file]");
  const outIdx = args.indexOf("--out");
  const out = outIdx >= 0 ? args[outIdx + 1]! : "out/unreal-probe.json";
  const fp = await fingerprintBuild(root, { hashPaks: args.includes("--hash-paks") });
  const catalog = describeCatalog(resolveLayout(root).pakDir);
  const report = { generatedAt: new Date().toISOString(), tool: "maestro-custom-songs unreal-probe 1", fingerprint: fp, profile: matchProfile(fp) ?? null, catalog };
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ build: fp.steamBuildId, exe: fp.exeSha256, engine: fp.engineMarker, paks: fp.paks.length, sig: fp.signatureFiles.length, iostore: fp.ioStoreFiles.length, mods: fp.modsFolderExists, profile: report.profile?.status ?? "UNKNOWN", catalog: catalog.summary }, null, 1));
  console.log(`report: ${out}`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
