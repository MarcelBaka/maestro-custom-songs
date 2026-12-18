/**
 * IPC for the "Maestro (VR)" tab: detect the game, show compatibility and per-song state, rebuild the pak
 * in a worker process, install/remove/repair/restore it, launch the game through Steam, logs and
 * diagnostics. Installing is always an explicit user action with a confirmation, because the
 * integration is not verified in the game yet.
 */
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
import type { GameOverview, Result, Settings } from "../shared/api";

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
let building: Promise<AppBuildResult> | null = null;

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
      building: !!building,
      buildPending: !!s.buildPending,
      lastBuild: last ? { ok: last.ok, pakSha256: last.pakSha256, error: last.error, warnings: last.raw?.validation?.warnings ?? [], pakPath: join(buildDir(), DEFAULT_PAK_NAME) } : null,
      ffmpeg: ffmpegAvailable(ffmpegPath(s)),
      autoRebuild: s.autoRebuild !== false,
      orchestraMode: s.orchestraMode ?? "reference",
    };
  }

  function runBuild(): Promise<AppBuildResult> {
    if (building) return building;
    const s = d.loadSettings();
    const st = installer(s);
    building = (async () => {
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
        child.send({ pakDir: resolveLayout(s.gameRoot!).pakDir, candidates, profileId: status.profile!.gestureProfile, outDir: buildDir(), orchestra: s.orchestraMode ?? "reference", ffmpeg: ffmpegPath(s) });
      });
      writeFileSync(lastBuildFile(), JSON.stringify({ ...result, versions } satisfies StoredBuild, null, 2));
      d.saveSettings({ ...d.loadSettings(), buildPending: false });
      if (result.ok) log().info("build finished", { sha256: result.build?.pakSha256, songs: result.build?.songs.map((x) => x.id), warnings: result.validation?.warnings });
      else log().error("build failed", { error: result.error, checks: result.checks.filter((c) => !c.ok), errors: result.validation?.errors });
      return result;
    })().finally(() => { building = null; });
    return building;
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
      const r = await dialog.showOpenDialog(d.win()!, { properties: ["openDirectory"], title: "Wskaż folder Maestro (…\\steamapps\\common\\Maestro)" });
      if (r.canceled || !r.filePaths[0]) return null;
      if (!existsSync(resolveLayout(r.filePaths[0]).exe)) throw new GameInstallError("E_GAME_NOT_FOUND", "this folder does not contain Maestro (WindowsNoEditor\\Maestro\\Binaries\\Win64\\Maestro-Win64-Shipping.exe)");
      d.saveSettings({ ...d.loadSettings(), gameRoot: r.filePaths[0] });
      return overview();
    }),
  );

  ipcMain.handle("game:setSongEnabled", (_e, id: string, enabled: boolean) =>
    guard(async () => {
      const s = d.loadSettings();
      const set = new Set(s.disabledSongs ?? []);
      if (enabled) set.delete(id); else set.add(id);
      d.saveSettings({ ...s, disabledSongs: [...set], buildPending: true });
      return overview();
    }),
  );

  ipcMain.handle("game:setOptions", (_e, o: { autoRebuild?: boolean; orchestraMode?: Settings["orchestraMode"] }) =>
    guard(async () => {
      const s = d.loadSettings();
      d.saveSettings({ ...s, ...o, buildPending: o.orchestraMode && o.orchestraMode !== s.orchestraMode ? true : s.buildPending });
      return overview();
    }),
  );

  /** Called by the renderer after any change on the Mods tab. */
  ipcMain.handle("game:songsChanged", () =>
    guard(async () => {
      const s = d.loadSettings();
      d.saveSettings({ ...s, buildPending: true });
      if (s.autoRebuild !== false && s.gameRoot) void runBuild().catch((e) => log().warn("auto rebuild skipped", { error: (e as Error).message }));
      return true as const;
    }),
  );

  ipcMain.handle("game:rebuild", () => guard(async () => { await runBuild(); return overview(); }));

  ipcMain.handle("game:install", () =>
    guard(async () => {
      const s = d.loadSettings();
      let last = readLastBuild();
      if (!last?.ok || s.buildPending) {
        await runBuild();
        last = readLastBuild();
      }
      if (!last?.ok || !last.raw?.build) throw new Error(`nothing to install: ${last?.error ?? "build failed"}`);
      const songs = last.raw.build.songs.map((x) => ({ id: x.id, title: x.title }));
      const answer = await dialog.showMessageBox(d.win()!, {
        type: "warning",
        buttons: ["Zainstaluj w Maestro", "Anuluj"],
        defaultId: 1,
        cancelId: 1,
        message: `Zainstalować ${songs.length} utwór(ów) w Maestro?`,
        detail: `Plik ${DEFAULT_PAK_NAME} trafi do ${resolveLayout(s.gameRoot!).pakDir}\\~mods. Oryginalne pliki gry nie są zmieniane, a poprzednia wersja zostaje zachowana. Integracja nie została jeszcze zweryfikowana w VR. Zmiany wczytają się przy następnym uruchomieniu Maestro.`,
      });
      if (answer.response !== 0) throw new Error("Anulowano");
      return installer(s).install(join(buildDir(), DEFAULT_PAK_NAME), songs);
    }),
  );

  ipcMain.handle("game:uninstall", () =>
    guard(async () => {
      const answer = await dialog.showMessageBox(d.win()!, { type: "warning", buttons: ["Usuń mod", "Anuluj"], defaultId: 1, cancelId: 1, message: "Usunąć mod Custom Songs z Maestro?", detail: "Usuwany jest tylko nasz plik MaestroCustomSongs_P.pak. Kopie zostają w danych aplikacji." });
      if (answer.response !== 0) throw new Error("Anulowano");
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
