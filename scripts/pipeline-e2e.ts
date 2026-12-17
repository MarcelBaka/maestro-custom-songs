/**
 * End-to-end check of D9/D10: the SAME ZIP goes editor export → mod manager install → runtime.
 *
 *   1. exportPackage() (the function behind the editor's "Eksportuj ZIP" button) builds the package
 *      from the synthetic OGG fixture, with and without audio;
 *   2. a local HTTP server plays the GitHub index + release assets;
 *   3. ModManager installs from that index into a CustomSongs folder whose path has spaces and Polish characters;
 *   4. dotnet test reads that folder with the C# runtime library;
 *   5. Unity (batchmode) builds the test scene and runs PlayMode tests that load the audio with
 *      UnityWebRequestMultimedia and play the map against the DSP clock.
 *
 * Usage: npm run pipeline [-- --skip-unity]
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { exportPackage } from "../src/core/exporter";
import { sha256Hex } from "../src/core/hash";
import { ModManager } from "../src/core/manager/modManager";
import { LocalIndexServer } from "../src/core/manager/testServer";
import { newProject } from "../src/core/project";
import type { Note, SongIndex } from "../src/core/types";

const repo = resolve(__dirname, "..");
const out = join(repo, "out", "pipeline");
const skipUnity = process.argv.includes("--skip-unity");
const report: Record<string, unknown> = { startedAt: new Date().toISOString() };
const log = (s: string) => console.log(`[pipeline] ${s}`);

function unityExe(): string | undefined {
  if (process.env.UNITY_EXE && existsSync(process.env.UNITY_EXE)) return process.env.UNITY_EXE;
  const version = readFileSync(join(repo, "unity-plugin", "unity", "ProjectSettings", "ProjectVersion.txt"), "utf8").match(/m_EditorVersion: (\S+)/)?.[1];
  const p = `C:\\Program Files\\Unity\\Hub\\Editor\\${version}\\Editor\\Unity.exe`;
  return existsSync(p) ? p : undefined;
}

/** Copies the scene and any .meta file that does not exist yet in the repo (existing GUIDs are never changed). */
function syncBack(from: string, to: string) {
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, e.name);
    const dst = join(to, e.name);
    if (e.isDirectory()) {
      if (existsSync(dst)) syncBack(src, dst);
      else if (e.name === "Scenes") cpSync(src, dst, { recursive: true });
    } else if ((e.name.endsWith(".meta") && !existsSync(dst)) || e.name.endsWith(".unity")) cpSync(src, dst);
  }
}

async function main() {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "release"), { recursive: true });

  // 1. editor export ------------------------------------------------------------
  const audio = new Uint8Array(readFileSync(join(repo, "fixtures", "audio", "synthetic.ogg")));
  const p = newProject();
  p.meta = { id: "pipeline.synthetic-ogg", title: "Pipeline – syntetyczny OGG", artist: "Generator", mapper: "Pipeline", version: "1.0.0", tags: ["test"] };
  p.audio = { path: "synthetic.ogg", durationMs: 2000, sha256: sha256Hex(audio) };
  p.timing = { bpm: 120, offsetMs: 0, snap: 4 };
  const notes: Note[] = [];
  for (let t = 250; t <= 1750; t += 125) notes.push({ t, lane: (t / 125) % 4, type: "tap" });
  notes.push({ t: 1000, lane: 3, type: "hold", durationMs: 500 });
  p.difficulties = [{ id: "normal", name: "Normal", level: 3, notes: notes.filter((n, i, a) => a.findIndex((x) => x.t === n.t && x.lane === n.lane) === i) }];
  const full = exportPackage(p, audio, { includeAudio: true });
  const noaudio = exportPackage(p, audio, { includeAudio: false });
  writeFileSync(join(out, "release", full.fileName), full.zip);
  writeFileSync(join(out, "release", noaudio.fileName), noaudio.zip);
  report.export = { full: { file: full.fileName, sha256: full.sha256, bytes: full.zip.length }, noaudio: { file: noaudio.fileName, sha256: noaudio.sha256 } };
  log(`exported ${full.fileName} (${full.sha256.slice(0, 12)}…) and ${noaudio.fileName}`);

  // 2. local stand-in for the GitHub index -----------------------------------------
  const server = await new LocalIndexServer().start();
  server.files.set(`/releases/${full.fileName}`, full.zip);
  server.files.set(`/releases/${noaudio.fileName}`, noaudio.zip);
  const index: SongIndex = {
    formatVersion: 1,
    generatedAt: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    songs: [
      {
        id: p.meta.id,
        title: p.meta.title,
        artist: p.meta.artist,
        mapper: p.meta.mapper,
        version: p.meta.version,
        tags: p.meta.tags,
        audioSha256: sha256Hex(audio),
        packages: [
          { variant: "full", url: `${server.baseUrl}/releases/${full.fileName}`, sha256: full.sha256, sizeBytes: full.zip.length },
          { variant: "noaudio", url: `${server.baseUrl}/releases/${noaudio.fileName}`, sha256: noaudio.sha256, sizeBytes: noaudio.zip.length },
        ],
      },
    ],
  };
  server.files.set("/index.json", new TextEncoder().encode(JSON.stringify(index)));
  writeFileSync(join(out, "index.json"), JSON.stringify(index, null, 2));

  // 3. mod manager install ----------------------------------------------------------
  // Under %TEMP% (short) so the deep session folder does not push Unity/.NET past MAX_PATH.
  const base = join(tmpdir(), "mcs-pipeline");
  rmSync(base, { recursive: true, force: true });
  const songsRoot = join(base, "Gra testowa – Żółć Łódź", "CustomSongs");
  const m = new ModManager({ songsRoot, cacheDir: join(base, "cache"), indexUrl: `${server.baseUrl}/index.json` });
  const { index: fetched, source } = await m.getIndex();
  const receipt = await m.installFromIndex(fetched, p.meta.id, "full");
  await server.stop();
  const installed = await m.listInstalled();
  report.install = { songsRoot, indexSource: source, receipt, installed: installed.map((s) => ({ id: s.id, valid: s.valid, hasAudio: s.hasAudio })) };
  if (!installed[0]?.valid || !installed[0].hasAudio) throw new Error("manager install produced an invalid song");
  log(`installed ${receipt.id}@${receipt.version} into ${songsRoot}`);

  const env = { ...process.env, MCS_PIPELINE_SONGS_ROOT: songsRoot, MCS_PIPELINE_SONG_ID: p.meta.id, MCS_REPO_ROOT: repo };

  // 4. C# runtime library -------------------------------------------------------------
  const trxDir = join(out, "dotnet");
  const dotnet = spawnSync(
    "dotnet",
    ["test", join(repo, "unity-plugin", "dotnet", "Maestro.CustomSongs.Tests"), "--filter", "FullyQualifiedName~ReadsPackageExportedByEditorAndInstalledByManager", "--logger", "trx;LogFileName=pipeline.trx", "--results-directory", trxDir],
    { env, encoding: "utf8" },
  );
  const dotnetOut = dotnet.stdout + dotnet.stderr;
  const trx = existsSync(join(trxDir, "pipeline.trx")) ? readFileSync(join(trxDir, "pipeline.trx"), "utf8") : "";
  const counters = trx.match(/<Counters [^>]*>/)?.[0] ?? "";
  const num = (k: string) => Number(counters.match(new RegExp(`${k}="(\\d+)"`))?.[1] ?? -1);
  const passed = num("passed") === 1 && num("failed") === 0;
  report.dotnet = { exitCode: dotnet.status, total: num("total"), passed: num("passed"), failed: num("failed"), notExecuted: num("notExecuted") };
  if (dotnet.status !== 0 || !passed) {
    console.log(dotnetOut);
    throw new Error("dotnet pipeline test failed");
  }
  log("dotnet: runtime library read the installed package ✓");

  // 5. Unity PlayMode -----------------------------------------------------------------
  const unity = unityExe();
  if (skipUnity || !unity) {
    report.unity = { status: "skipped", reason: skipUnity ? "--skip-unity" : "Unity editor not found (set UNITY_EXE)" };
    log("unity: skipped");
  } else {
    const proj = join(tmpdir(), "mcs-unity", "proj");
    const work = join(tmpdir(), "mcs-unity");
    for (const d of ["Assets", "Packages", "ProjectSettings"]) {
      rmSync(join(proj, d), { recursive: true, force: true });
      cpSync(join(repo, "unity-plugin", "unity", d), join(proj, d), { recursive: true });
    }
    rmSync(join(work, "package"), { recursive: true, force: true });
    cpSync(join(repo, "unity-plugin", "package"), join(work, "package"), { recursive: true });
    // manifest points at file:../../package relative to Packages/, i.e. <work>/package
    const runUnity = (args: string[], logName: string) => {
      const logFile = join(out, logName);
      const r = spawnSync(unity, ["-batchmode", "-projectPath", proj, "-logFile", logFile, ...args], { env, encoding: "utf8", timeout: 20 * 60 * 1000 });
      return { status: r.status, logFile };
    };
    log(`unity: ${unity} (project copy at ${proj})`);
    const build = runUnity(["-executeMethod", "Maestro.CustomSongs.Editor.SceneBuilder.Build", "-quit"], "unity-build-scene.log");
    const results = join(out, "unity-playmode-results.xml");
    const tests = runUnity(["-runTests", "-testPlatform", "PlayMode", "-testResults", results], "unity-playmode.log");
    let summary: Record<string, string> = {};
    if (existsSync(results)) {
      const xml = readFileSync(results, "utf8");
      const run = xml.match(/<test-run [^>]*>/)?.[0] ?? "";
      for (const k of ["total", "passed", "failed", "skipped", "result"]) summary[k] = run.match(new RegExp(`${k}="([^"]*)"`))?.[1] ?? "?";
      const verified = readFileSync(tests.logFile, "utf8").match(/\[CustomSongs\] verified[^\n]*/)?.[0];
      if (verified) summary.verified = verified;
      if (build.status === 0 && existsSync(join(proj, "Assets", "Scenes", "CustomSongsTest.unity"))) {
        // keep the generated scene and the .meta files (script GUIDs the scene refers to) in the repo
        syncBack(join(proj, "Assets"), join(repo, "unity-plugin", "unity", "Assets"));
        syncBack(join(work, "package"), join(repo, "unity-plugin", "package"));
        cpSync(join(proj, "ProjectSettings", "EditorBuildSettings.asset"), join(repo, "unity-plugin", "unity", "ProjectSettings", "EditorBuildSettings.asset"));
      }
    } else summary = { result: "no results file", hint: `see ${tests.logFile}` };
    report.unity = { status: tests.status === 0 ? "passed" : "failed", buildSceneExit: build.status, testsExit: tests.status, summary };
    log(`unity: ${JSON.stringify(summary)}`);
    if (tests.status !== 0) throw new Error(`Unity PlayMode tests failed (exit ${tests.status}), see ${tests.logFile}`);
  }
  report.ok = true;
}

main()
  .catch((e) => {
    report.ok = false;
    report.error = String(e?.stack ?? e);
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
    log(`report: ${join(out, "report.json")}`);
  });
