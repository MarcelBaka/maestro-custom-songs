/**
 * IPC for the "Maestro (VR)" tab: detect the game, show compatibility and per-song state, rebuild the pak
 * in a worker process, install/remove/repair/restore it, launch the game through Steam, logs and
 * diagnostics. Installing is always an explicit user action with a confirmation, because the
 * integration is experimental (IN_GAME_PARTIAL).
 */
import { DEFAULT_ENSEMBLE, parseEnsemble, type EnsembleId } from "../core/ensemble";
import * as arg from "../core/ipc-args";
import { BrowserWindow, dialog, ipcMain, shell, app } from "electron";
import { fork } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModManager } from "../core/manager/modManager";
import { ffmpegAvailable } from "../../unreal-adapter/src/audio-converter";
import { collectDiagnostics } from "../../unreal-adapter/src/diagnostics";
import { EventLog } from "../../unreal-adapter/src/event-log";
import { resolveLayout } from "../../unreal-adapter/src/game-detector";
import { GameInstaller, GameInstallError } from "../../unreal-adapter/src/game-installer";
import { DEFAULT_PAK_NAME } from "../../unreal-adapter/src/pak-builder";
import type { AppBuildResult } from "../../unreal-adapter/src/song-builder";
import { songStates, type LastBuild } from "../../unreal-adapter/src/song-states";
import { findMaestro, MAESTRO_LAUNCH_URL } from "../../unreal-adapter/src/steam";
import { GameAssets } from "../../unreal-adapter/src/game-assets";
import { listGameSongs, readGameSong, type GameSongEntry } from "../../unreal-adapter/src/game-chart-reader";
import { getProfile } from "../../unreal-adapter/src/gesture-mapper";
import { sha256Hex } from "../core/hash";
import { newProject } from "../core/project";
import { MAESTRO_ORIGINAL_TAG } from "../core/types";
import type { GameOverview, OpenedProject, Result, Settings } from "../shared/api";
import { BuildCoordinator } from "./build-coordinator";

interface Deps {
  win: () => BrowserWindow | null;
  loadSettings: () => Settings;
  saveSettings: (s: Settings) => void;
  manager: () => ModManager;
}

const stateDir = () => join(app.getPath("userData"), "unreal");
const buildDir = () => join(stateDir(), "build");
const lastBuildFile = () => join(buildDir(), "app-build.json");
const log = () => new EventLog(join(stateDir(), "logs", "unreal.log"));

function ffmpegPath(s: Settings) {
  return s.ffmpegPath || "ffmpeg";
}

function installer(s: Settings): GameInstaller {
  if (!s.gameRoot) throw new GameInstallError("E_GAME_NOT_FOUND", "no Maestro folder set — use Detect Game or choose the folder");
  mkdirSync(stateDir(), { recursive: true });
  return new GameInstaller({ gameRoot: s.gameRoot, stateDir: stateDir(), log: log() });
}

/** Stored build result plus the song versions it was built from. */
type StoredBuild = AppBuildResult & { versions?: Record<string, string> };

function readLastBuild(): (LastBuild & { raw?: StoredBuild }) | undefined {
  try {
    const r = JSON.parse(readFileSync(lastBuildFile(), "utf8")) as StoredBuild;
    return {
      ok: r.ok,
      pakSha256: r.build?.pakSha256,
      songs: (r.build?.songs ?? []).map((x) => ({ id: x.id, version: r.versions?.[x.id] ?? "" })),
      checks: r.checks,
      error: r.error,
      raw: r,
    };
  } catch {
    return undefined;
  }
}

function fail(e: unknown): Result<never> {
  if (e instanceof GameInstallError) return { ok: false, error: e.message, code: e.code, details: e.details };
  return { ok: false, error: (e as Error).message ?? String(e) };
}

async function guard<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    log().error("operation failed", { error: (e as Error).message });
    return fail(e);
  }
}

/** The game's paks, read once per Maestro folder (reading the indexes takes a moment). */
let gameAssets: { root: string; g: GameAssets; songs: GameSongEntry[] } | null = null;
async function gameSongs(s: Settings) {
  const st = await installer(s).status();
  if (st.compat === "NOT_FOUND") throw new GameInstallError("E_GAME_NOT_FOUND", "Maestro not found — use Detect Game on the Maestro (VR) tab first");
  if (!st.profile) throw new GameInstallError("E_INCOMPATIBLE_BUILD", "this Maestro build is not supported (the game was probably updated)");
  let cached = gameAssets;
  if (!cached || cached.root !== s.gameRoot) {
    const g = new GameAssets(resolveLayout(s.gameRoot!).pakDir);
    cached = gameAssets = { root: s.gameRoot!, g, songs: listGameSongs(g) };
  }
  return { ...cached, profile: getProfile(st.profile.gestureProfile) };
}

/** Valid stored choices only: the settings file can be edited by hand. */
function ensemblesOf(s: Settings): Record<string, EnsembleId> {
  const out: Record<string, EnsembleId> = {};
  for (const [id, v] of Object.entries(s.ensembles ?? {})) {
    const e = parseEnsemble(v);
    if (e && e !== DEFAULT_ENSEMBLE) out[id] = e;
  }
  return out;
}

const LEVELS = { Easy: 3, Medium: 6, Hard: 9, Expert: 12 } as const;

export function registerGameIpc(d: Deps) {
  async function overview(): Promise<GameOverview> {
    const s = d.loadSettings();
    const installed = await d.manager().listInstalled();
    const last = readLastBuild();
    let status: GameOverview["status"] = null;
    if (s.gameRoot) {
      try {
        status = await installer(s).status();
      } catch {
        status = null;
      }
    }
    const rows = songStates(installed, { disabled: s.disabledSongs ?? [], pending: !!s.buildPending, lastBuild: last, deployedSha: status?.mod.state === "INSTALLED" ? status.mod.sha256 : undefined });
    return {
      gameRoot: s.gameRoot ?? "",
      status,
      songs: rows,
      building: builds.isRunning,
      buildPending: !!s.buildPending,
      lastBuild: last ? { ok: last.ok, pakSha256: last.pakSha256, error: last.error, warnings: last.raw?.validation?.warnings ?? [], pakPath: join(buildDir(), DEFAULT_PAK_NAME) } : null,
      ffmpeg: ffmpegAvailable(ffmpegPath(s)),
      autoRebuild: s.autoRebuild !== false,
      orchestraMode: s.orchestraMode ?? "reference",
      ensembles: ensemblesOf(s),
    };
  }

  /** One pak build from the songs as they are now (the snapshot is taken here). */
  async function buildPak(): Promise<AppBuildResult> {
    const s = d.loadSettings();
    const st = installer(s);
    const status = await st.status();
    if (status.compat === "NOT_FOUND") throw new GameInstallError("E_GAME_NOT_FOUND", "Maestro not found");
    if (!status.profile) throw new GameInstallError("E_INCOMPATIBLE_BUILD", "this Maestro build is not supported (the game was probably updated)");
    const installed = await d.manager().listInstalled();
    const disabled = new Set(s.disabledSongs ?? []);
    const candidates = installed.filter((x) => x.valid && x.hasAudio && !disabled.has(x.id)).map((x) => ({ id: x.id, dir: join(s.songsRoot, x.id) }));
    const versions = Object.fromEntries(installed.map((x) => [x.id, x.version]));
    log().info("build started", { songs: candidates.map((c) => c.id) });
    mkdirSync(buildDir(), { recursive: true });
    const result = await new Promise<AppBuildResult>((resolve) => {
      const child = fork(join(__dirname, "unreal-worker.js"), [], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
      let settled = false;
      child.on("message", (m: { type: string; step?: string; done?: number; total?: number; result?: AppBuildResult }) => {
        if (m.type === "progress") d.win()?.webContents.send("game:progress", { step: m.step, done: m.done, total: m.total });
        if (m.type === "result" && m.result) { settled = true; resolve(m.result); }
      });
      child.on("exit", (code) => { if (!settled) resolve({ ok: false, checks: [], error: `build worker exited with code ${code}` }); });
      child.send({ pakDir: resolveLayout(s.gameRoot!).pakDir, candidates, profileId: status.profile!.gestureProfile, outDir: buildDir(), orchestra: s.orchestraMode ?? "reference", ensembles: ensemblesOf(s), ffmpeg: ffmpegPath(s) });
    });
    writeFileSync(lastBuildFile(), JSON.stringify({ ...result, versions } satisfies StoredBuild, null, 2));
    if (result.ok) log().info("build finished", { sha256: result.build?.pakSha256, songs: result.build?.songs.map((x) => x.id), warnings: result.validation?.warnings });
    else log().error("build failed", { error: result.error, checks: result.checks.filter((c) => !c.ok), errors: result.validation?.errors });
    return result;
  }

  // Changes made while a build runs keep the pak pending (and trigger another automatic build) instead of
  // being cleared by the build that started before them — see build-coordinator.ts.
  const builds = new BuildCoordinator(
    buildPak,
    {
      onSettled: (fresh) => { if (fresh) d.saveSettings({ ...d.loadSettings(), buildPending: false }); },
      rebuildAfterStale: () => { const s = d.loadSettings(); return s.autoRebuild !== false && !!s.gameRoot; },
      onError: (e) => log().warn("auto rebuild skipped", { error: (e as Error).message }),
    },
    !!d.loadSettings().buildPending,
  );
  const runBuild = () => builds.run();
  /** Marks the pak as out of date (persisted, and counted for builds already running). */
  function markPending(extra: Partial<Settings> = {}) {
    builds.markChanged();
    d.saveSettings({ ...d.loadSettings(), ...extra, buildPending: true });
  }

  ipcMain.handle("game:overview", () => guard(overview));

  ipcMain.handle("game:detect", () =>
    guard(async () => {
      const found = findMaestro();
      log().info("detect", { found: found.map((f) => f.installDir) });
      if (found[0]) d.saveSettings({ ...d.loadSettings(), gameRoot: found[0].installDir });
      return { found, overview: await overview() };
    }),
  );

  ipcMain.handle("game:chooseFolder", () =>
    guard(async () => {
      const r = await dialog.showOpenDialog(d.win()!, { properties: ["openDirectory"], title: "Choose the Maestro folder (…\\steamapps\\common\\Maestro)" });
      if (r.canceled || !r.filePaths[0]) return null;
      if (!existsSync(resolveLayout(r.filePaths[0]).exe)) throw new GameInstallError("E_GAME_NOT_FOUND", "this folder does not contain Maestro (WindowsNoEditor\\Maestro\\Binaries\\Win64\\Maestro-Win64-Shipping.exe)");
      d.saveSettings({ ...d.loadSettings(), gameRoot: r.filePaths[0] });
      return overview();
    }),
  );

  ipcMain.handle("game:setSongEnabled", (_e, idArg: unknown, enabledArg: unknown) =>
    guard(async () => {
      const id = arg.songId(idArg);
      const enabled = arg.bool(enabledArg, "enabled");
      const s = d.loadSettings();
      const set = new Set(s.disabledSongs ?? []);
      if (enabled) set.delete(id); else set.add(id);
      markPending({ disabledSongs: [...set] });
      return overview();
    }),
  );

  ipcMain.handle("game:ensembles", () => guard(async () => ensemblesOf(d.loadSettings())));
  ipcMain.handle("game:setEnsemble", (_e, idArg: unknown, ensembleArg: unknown) =>
    guard(async () => {
      const id = arg.songId(idArg);
      const e = arg.ensemble(ensembleArg);
      const s = d.loadSettings();
      const all = ensemblesOf(s);
      const before = all[id] ?? DEFAULT_ENSEMBLE;
      if (e === DEFAULT_ENSEMBLE) delete all[id]; else all[id] = e;
      // only a song that is in the library ends up in the pak; for the others the choice is just kept
      const installed = (await d.manager().listInstalled()).some((x) => x.id === id);
      if (installed && e !== before) markPending({ ensembles: all });
      else d.saveSettings({ ...d.loadSettings(), ensembles: all });
      return all;
    }),
  );

  ipcMain.handle("game:setOptions", (_e, oArg: unknown) =>
    guard(async () => {
      const o = arg.gameOptions(oArg); // only these two fields: the UI cannot change folders through this
      const s = d.loadSettings();
      if (o.orchestraMode && o.orchestraMode !== s.orchestraMode) markPending(o);
      else d.saveSettings({ ...s, ...o });
      return overview();
    }),
  );

  // ---- Maestro's own songs, opened read-only as study copies (never exported, see MAESTRO_ORIGINAL_TAG)
  ipcMain.handle("game:listOriginalSongs", () => guard(async () => (await gameSongs(d.loadSettings())).songs));
  ipcMain.handle("game:openOriginalSong", (_e, trackArg: unknown) =>
    guard(async (): Promise<OpenedProject> => {
      const track = arg.str(trackArg, "song", 512);
      const { g, songs, profile } = await gameSongs(d.loadSettings());
      if (!songs.some((x) => x.track === track)) throw new Error("not a song of the installed game");
      const song = readGameSong(g, track, profile);
      const folder = track.split("/").slice(-2, -1)[0]!;
      const project = newProject();
      project.meta = {
        id: `maestro-${folder.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")}`.slice(0, 64),
        title: song.entry.title,
        artist: song.entry.composer || "Maestro",
        mapper: "Maestro (original chart, study copy)",
        version: "1.0.0",
        tags: [MAESTRO_ORIGINAL_TAG],
      };
      project.timing = { ...song.charts[3]!.beatmap.timing };
      project.audio = song.ogg ? { path: "game audio (not saved)", durationMs: song.durationMs, sha256: sha256Hex(new Uint8Array(song.ogg)) } : null;
      project.difficulties = song.charts.map((c) => ({ id: c.slot.toLowerCase(), name: c.slot, level: LEVELS[c.slot], notes: c.beatmap.notes, ...(c.beatmap.sides ? { sides: c.beatmap.sides } : {}), ...(c.beatmap.dynamics ? { dynamics: c.beatmap.dynamics } : {}), ...(c.beatmap.cues ? { cues: c.beatmap.cues } : {}) }));
      const cues = song.charts.reduce((n, c) => n + c.skipped.cues, 0);
      const warnings = [`Study copy of Maestro's own chart — it cannot be exported or shared. The game's tempo is uneven, so grid lines may drift; note times are exact.`];
      if (cues) warnings.push(`${cues} circles (cues) for musicians outside our list, such as choirs and soloists, are not shown.`);
      const ogg = song.ogg;
      return {
        project,
        path: null,
        // the game's audio stays in memory: no path, so it can never be exported or written by Save
        audio: ogg ? { path: "", name: `${song.entry.title} (from the game)`, bytes: ogg.buffer.slice(ogg.byteOffset, ogg.byteOffset + ogg.byteLength) as ArrayBuffer } : null,
        source: `${song.entry.title} (Maestro)`,
        warnings,
        coverDataUrl: null,
      };
    }),
  );

  /** Called by the renderer after any change on the Mods tab. */
  ipcMain.handle("game:songsChanged", () =>
    guard(async () => {
      markPending();
      const s = d.loadSettings();
      if (s.autoRebuild !== false && s.gameRoot) void runBuild().catch((e) => log().warn("auto rebuild skipped", { error: (e as Error).message }));
      return true as const;
    }),
  );

  ipcMain.handle("game:rebuild", () => guard(async () => { await runBuild(); return overview(); }));

  ipcMain.handle("game:install", () =>
    guard(async () => {
      const s = d.loadSettings();
      let last = readLastBuild();
      if (!last?.ok || s.buildPending || builds.isRunning) {
        await builds.runUntilFresh(); // never installs a pak built before the latest song change
        last = readLastBuild();
      }
      if (!last?.ok || !last.raw?.build) throw new Error(`nothing to install: ${last?.error ?? "build failed"}`);
      const songs = last.raw.build.songs.map((x) => ({ id: x.id, title: x.title }));
      const answer = await dialog.showMessageBox(d.win()!, {
        type: "warning",
        buttons: ["Install to Maestro", "Cancel"],
        defaultId: 1,
        cancelId: 1,
        message: `Install ${songs.length} song(s) to Maestro?`,
        detail: `${DEFAULT_PAK_NAME} will be copied to ${resolveLayout(s.gameRoot!).pakDir}\\~mods. The original game files are not modified and the previous version is kept. The integration is experimental: songs play in VR, but restoring the game by removing the mod has not been tested there yet. The changes load the next time Maestro starts.`,
      });
      if (answer.response !== 0) throw new Error("Cancelled");
      return installer(s).install(join(buildDir(), DEFAULT_PAK_NAME), songs);
    }),
  );

  ipcMain.handle("game:uninstall", () =>
    guard(async () => {
      const answer = await dialog.showMessageBox(d.win()!, { type: "warning", buttons: ["Remove Mod", "Cancel"], defaultId: 1, cancelId: 1, message: "Remove the Custom Songs mod from Maestro?", detail: "Only our MaestroCustomSongs_P.pak file is removed. Backups stay in the app's data folder." });
      if (answer.response !== 0) throw new Error("Cancelled");
      await installer(d.loadSettings()).uninstall();
      return true as const;
    }),
  );

  ipcMain.handle("game:repair", () => guard(() => installer(d.loadSettings()).repair()));
  ipcMain.handle("game:restore", () => guard(() => installer(d.loadSettings()).restore()));
  ipcMain.handle("game:launch", () =>
    guard(async () => {
      log().info("launch via Steam", { url: MAESTRO_LAUNCH_URL });
      await shell.openExternal(MAESTRO_LAUNCH_URL);
      return true as const;
    }),
  );
  ipcMain.handle("game:logs", () => guard(async () => ({ entries: log().tail(300), file: log().file })));
  ipcMain.handle("game:openLogsFolder", () => guard(async () => { await shell.openPath(join(stateDir(), "logs")); return true as const; }));
  ipcMain.handle("game:diagnostics", () =>
    guard(async () => {
      const s = d.loadSettings();
      const bundle = await collectDiagnostics(installer(s), { lastBuildReportFile: lastBuildFile(), ffmpeg: ffmpegPath(s) });
      const dir = join(stateDir(), "diagnostics");
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `mcs-diagnostics-${bundle.createdAt.replace(/[:.]/g, "-")}.json`);
      writeFileSync(file, JSON.stringify(bundle, null, 2));
      shell.showItemInFolder(file);
      return file;
    }),
  );
}
