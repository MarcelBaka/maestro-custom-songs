import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { CustomSongsError } from "../core/errors";
import { exportPackage, validateProject } from "../core/exporter";
import { sha256Hex } from "../core/hash";
import { projectFromPackage } from "../core/importer";
import { writeFileAtomic } from "../core/fs-atomic";
import { buildIndex } from "../core/index-builder";
import * as arg from "../core/ipc-args";
import { ModManager, SONG_ID_RE } from "../core/manager/modManager";
import type { NetOptions } from "../core/manager/net";
import { formatLength, type OtherAudio } from "../core/manager/other-audio";
import { parseProject, serializeProject, PROJECT_EXTENSION, type ProjectFile } from "../core/project";
import { makeSineWav } from "../core/wav";
import { safeUnzip } from "../core/zip";
import type { AudioFilePayload, DroppedResult, OpenedProject, Result, Settings } from "../shared/api";
import { registerGameIpc } from "./game-integration";
import { registerUpdater } from "./updater";

const SMOKE = process.argv.includes("--smoke-test");
// Isolated data folder for automated runs (smoke tests), so they never touch the user's settings.
// One data folder for every way the app runs (npm start, the portable folder, the installed app — whose
// product name would otherwise give it a different folder): settings, game receipts, backups and recovery
// copies survive installing and updating.
app.setPath("userData", process.env.MCS_USER_DATA || join(app.getPath("appData"), "maestro-custom-songs"));
const AUDIO_FILTER = { name: "Audio (OGG, MP3, WAV)", extensions: ["ogg", "mp3", "wav"] };
const ZIP_FILTER = { name: "Song package (ZIP)", extensions: ["zip"] };
const PROJECT_FILTER = { name: "Maestro Custom Songs project", extensions: [PROJECT_EXTENSION.slice(1)] };
const COVER_FILTER = { name: "Cover image (PNG, JPEG)", extensions: ["png", "jpg", "jpeg"] };
const MAX_COVER_BYTES = 10 * 1024 * 1024;

let win: BrowserWindow | null = null;
/** Audio files the user picked (dialog or opened project). The renderer may only refer to these. */
const allowedAudio = new Set<string>();
/** Cover images the user picked or that came with an opened project/package. */
const allowedCover = new Set<string>();
/** Project files the user opened or chose in a save dialog: Save without a dialog may only write to these. */
const allowedProjectPaths = new Set<string>();

// ------------------------------------------------------------------ settings

function settingsPath() {
  return join(app.getPath("userData"), "settings.json");
}

function defaultSettings(): Settings {
  return {
    songsRoot: join(app.getPath("documents"), "Maestro Custom Songs", "CustomSongs"),
    indexUrl: process.env.MCS_INDEX_URL ?? "",
  };
}

function loadSettings(): Settings {
  try {
    return { ...defaultSettings(), ...JSON.parse(readFileSync(settingsPath(), "utf8")) };
  } catch {
    return defaultSettings();
  }
}

function saveSettings(s: Settings) {
  mkdirSync(dirname(settingsPath()), { recursive: true });
  writeFileSync(settingsPath(), JSON.stringify(s, null, 2));
}

function manager(net?: NetOptions): ModManager {
  const s = loadSettings();
  return new ModManager({ songsRoot: s.songsRoot, cacheDir: join(app.getPath("userData"), "index-cache"), indexUrl: s.indexUrl, net });
}

/** The network operation the user can cancel from the Mods tab (one at a time). */
let modsAbort: AbortController | null = null;

/** Cancellation and progress (throttled to ~10 updates a second) for one Mods tab operation. */
function uiNet(): NetOptions {
  modsAbort?.abort();
  const ctl = new AbortController();
  modsAbort = ctl;
  let last = 0;
  return {
    signal: ctl.signal,
    onProgress: (received, total) => {
      const now = Date.now();
      if (now - last < 100 && received < total) return;
      last = now;
      win?.webContents.send("mods:progress", { received, total });
    },
  };
}

// ------------------------------------------------------------------ helpers

function fail(e: unknown): Result<never> {
  if (e instanceof CustomSongsError) return { ok: false, error: e.message, code: e.code, issues: e.issues, details: e.details };
  return { ok: false, error: (e as Error).message ?? String(e) };
}

async function guard<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (e) {
    return fail(e);
  }
}

async function readAudio(path: string): Promise<AudioFilePayload> {
  const buf = await readFile(path);
  allowedAudio.add(resolve(path));
  return { path: resolve(path), name: basename(path), bytes: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer };
}

async function readCover(path: string): Promise<{ path: string; dataUrl: string }> {
  const abs = resolve(path);
  const buf = await readFile(abs);
  if (buf.length > MAX_COVER_BYTES) throw new Error("the cover image is larger than 10 MB");
  const png = buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const jpeg = buf[0] === 0xff && buf[1] === 0xd8;
  if (!png && !jpeg) throw new Error("the cover must be a PNG or JPEG image");
  allowedCover.add(abs);
  return { path: abs, dataUrl: `data:image/${png ? "png" : "jpeg"};base64,${buf.toString("base64")}` };
}

function requireAllowedCover(p: string): string {
  const abs = resolve(p);
  if (!allowedCover.has(abs)) throw new Error("The cover image was not chosen by the user");
  return abs;
}

function requireAllowedAudio(p: string): string {
  const abs = resolve(p);
  if (!allowedAudio.has(abs)) throw new Error("The audio file was not chosen by the user");
  return abs;
}

/** Writes a project with audio and cover paths relative to the project file (absolute on another drive). */
async function writeProjectFile(target: string, project: ProjectFile, audioAbs: string | null): Promise<ProjectFile> {
  const copy: ProjectFile = JSON.parse(JSON.stringify(project));
  if (copy.audio && audioAbs) {
    const abs = requireAllowedAudio(audioAbs);
    const rel = relative(dirname(target), abs);
    copy.audio.path = isAbsolute(rel) ? abs : rel; // other drive → keep absolute
    copy.audio.sha256 = sha256Hex(new Uint8Array(await readFile(abs)));
  }
  if (copy.cover) {
    const abs = requireAllowedCover(copy.cover.path);
    const rel = relative(dirname(target), abs);
    copy.cover.path = isAbsolute(rel) ? abs : rel;
  }
  await writeFileAtomic(target, serializeProject(copy));
  return copy;
}

// ------------------------------------------------------------------ autosave (crash recovery)

function recoveryDir() {
  return join(app.getPath("userData"), "recovery");
}
const recoveryProject = () => join(recoveryDir(), `recovery${PROJECT_EXTENSION}`);
const recoveryMeta = () => join(recoveryDir(), "recovery.json");

async function clearRecovery(): Promise<void> {
  await rm(recoveryDir(), { recursive: true, force: true });
}

ipcMain.handle("project:autosave", (_e, projectArg: unknown, audioAbs: unknown, originalPath: unknown) =>
  guard(async () => {
    const project = arg.project(projectArg);
    const audio = typeof audioAbs === "string" && allowedAudio.has(resolve(audioAbs)) ? audioAbs : null;
    const copy: ProjectFile = JSON.parse(JSON.stringify(project));
    if (copy.cover && !allowedCover.has(resolve(copy.cover.path))) copy.cover = null;
    if (!audio) copy.audio = null;
    await writeProjectFile(recoveryProject(), copy, audio);
    const meta = { savedAt: Date.now(), title: String(project.meta?.title ?? ""), originalPath: typeof originalPath === "string" ? originalPath : null };
    await writeFileAtomic(recoveryMeta(), JSON.stringify(meta));
    return true as const;
  }),
);
ipcMain.handle("project:clearAutosave", () => guard(async () => { await clearRecovery(); return true as const; }));
ipcMain.handle("project:recovery", async () => {
  try {
    if (!existsSync(recoveryProject())) return null;
    return JSON.parse(await readFile(recoveryMeta(), "utf8")) as { savedAt: number; title: string; originalPath: string | null };
  } catch {
    return null;
  }
});
ipcMain.handle("project:openRecovery", () =>
  guard(async (): Promise<OpenedProject> => {
    const o = await openProjectPath(recoveryProject());
    allowedProjectPaths.delete(resolve(recoveryProject())); // Save must ask where to keep it
    return { ...o, path: null, source: "unsaved work" };
  }),
);
ipcMain.handle("app:close", () => win?.close());

// ------------------------------------------------------------------ IPC: editor

ipcMain.handle("audio:open", () =>
  guard(async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ["openFile"], filters: [AUDIO_FILTER] });
    if (r.canceled || !r.filePaths[0]) return null;
    return readAudio(r.filePaths[0]);
  }),
);

/**
 * Opens a song package (exported ZIP or installed folder) as a new, unsaved editor project. The audio is
 * copied to the app's data folder, so the project keeps working after the song is updated or removed.
 */
async function openPackage(files: Map<string, Uint8Array>, source: string): Promise<OpenedProject> {
  const imported = projectFromPackage(files, sha256Hex);
  const dir = join(app.getPath("userData"), "imported", `${imported.project.meta.id}-${Date.now()}`);
  let audio: AudioFilePayload | null = null;
  if (imported.audioFile) {
    await mkdir(dir, { recursive: true });
    const target = join(dir, imported.audioFile);
    await writeFile(target, files.get(imported.audioFile)!);
    audio = await readAudio(target);
  }
  let coverDataUrl: string | null = null;
  if (imported.coverFile) {
    await mkdir(dir, { recursive: true });
    const target = join(dir, imported.coverFile);
    await writeFile(target, files.get(imported.coverFile)!);
    const c = await readCover(target);
    imported.project.cover = { path: c.path };
    coverDataUrl = c.dataUrl;
  }
  return { project: imported.project, path: null, audio, source, warnings: imported.warnings, coverDataUrl };
}

/** Opens a .mcsproj (audio and cover resolved next to it) or a song package ZIP. */
async function openProjectPath(path: string): Promise<OpenedProject> {
  if (path.toLowerCase().endsWith(".zip")) return openPackage(safeUnzip(new Uint8Array(await readFile(path))), basename(path));
  const project = parseProject(await readFile(path, "utf8"));
  allowedProjectPaths.add(resolve(path));
  let audio: AudioFilePayload | null = null;
  if (project.audio) {
    const abs = isAbsolute(project.audio.path) ? project.audio.path : resolve(dirname(path), project.audio.path);
    if (existsSync(abs)) audio = await readAudio(abs);
  }
  const warnings: string[] = [];
  let coverDataUrl: string | null = null;
  if (project.cover) {
    const abs = isAbsolute(project.cover.path) ? project.cover.path : resolve(dirname(path), project.cover.path);
    try {
      const c = await readCover(abs);
      project.cover = { path: c.path }; // absolute from here on; Save makes it relative again
      coverDataUrl = c.dataUrl;
    } catch {
      warnings.push(`The cover image ${project.cover.path} was not found — choose it again`);
      project.cover = null;
    }
  }
  return { project, path, audio, source: basename(path), warnings, coverDataUrl };
}

ipcMain.handle("project:open", () =>
  guard(async (): Promise<OpenedProject | null> => {
    const r = await dialog.showOpenDialog(win!, {
      properties: ["openFile"],
      filters: [{ name: "Project or song package", extensions: [PROJECT_EXTENSION.slice(1), "zip"] }, PROJECT_FILTER, ZIP_FILTER],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return openProjectPath(r.filePaths[0]);
  }),
);

/**
 * A file dropped on the window. The path comes from the preload's webUtils.getPathForFile, which only
 * resolves files the user really dropped, so the renderer cannot name arbitrary files here.
 */
ipcMain.handle("drop:open", (_e, pathArg: unknown, targetArg: unknown) =>
  guard(async (): Promise<DroppedResult> => {
    const path = arg.str(pathArg, "path");
    const target = arg.oneOf(targetArg, "target", ["editor", "mods"] as const);
    if (!isAbsolute(path) || !existsSync(path)) throw new Error("the dropped item is not a file on this computer");
    const ext = path.toLowerCase().split(".").pop() ?? "";
    if (target === "mods") {
      if (ext !== "zip") throw new Error("drop a song package (.zip) here to install it");
      const r = await manager().installFromZipFile(path);
      return { kind: "installed", id: r.id, version: r.version };
    }
    if (["ogg", "mp3", "wav"].includes(ext)) return { kind: "audio", audio: await readAudio(path) };
    if (["png", "jpg", "jpeg"].includes(ext)) return { kind: "cover", ...(await readCover(path)) };
    if (ext === "zip" || `.${ext}` === PROJECT_EXTENSION) return { kind: "project", opened: await openProjectPath(path) };
    throw new Error("drop audio (OGG, MP3, WAV), a song package (.zip), a project (.mcsproj) or a cover image (PNG, JPEG)");
  }),
);

ipcMain.handle("index:build", (_e, baseUrlArg: unknown) =>
  guard(async () => {
    const baseUrl = arg.str(baseUrlArg, "download address", 2048);
    const r = await dialog.showOpenDialog(win!, { properties: ["openFile", "multiSelections"], filters: [ZIP_FILTER], title: "Choose the exported song ZIPs to list" });
    if (r.canceled || !r.filePaths.length) return null;
    const files = await Promise.all(r.filePaths.map(async (f) => ({ fileName: basename(f), bytes: new Uint8Array(await readFile(f)) })));
    const built = buildIndex(files, baseUrl, sha256Hex); // throws on a bad address
    if (!built.index.songs.length) throw new Error(`no valid song packages: ${built.skipped.map((x) => `${x.fileName} (${x.reason})`).join("; ")}`);
    const out = await dialog.showSaveDialog(win!, { defaultPath: join(dirname(r.filePaths[0]!), "index.json"), filters: [{ name: "Song index", extensions: ["json"] }] });
    if (out.canceled || !out.filePath) return null;
    await writeFile(out.filePath, JSON.stringify(built.index, null, 2) + "\n", "utf8");
    shell.showItemInFolder(out.filePath);
    return { path: out.filePath, songs: built.index.songs.length, packages: built.index.songs.reduce((n, x) => n + x.packages.length, 0), skipped: built.skipped };
  }),
);

// Opens an installed song from CustomSongs/<id>/ (read only: the folder itself is never changed).
ipcMain.handle("project:openSong", (_e, idArg: unknown) =>
  guard(async () => {
    const id = arg.songId(idArg);
    const dir = join(loadSettings().songsRoot, id);
    const files = new Map<string, Uint8Array>();
    for (const name of await readdir(dir)) {
      if (name.startsWith(".")) continue; // receipts and other manager files
      const p = join(dir, name);
      if ((await stat(p)).isFile()) files.set(name, new Uint8Array(await readFile(p)));
    }
    return openPackage(files, `CustomSongs/${id}`);
  }),
);

ipcMain.handle("project:save", (_e, projectArg: unknown, pathArg: unknown, audioArg: unknown, saveAsArg: unknown) =>
  guard(async () => {
    const project = arg.project(projectArg);
    const path = arg.optStr(pathArg, "path");
    const audioAbs = arg.optStr(audioArg, "audio path");
    const saveAs = arg.bool(saveAsArg, "saveAs");
    // only a file the user opened or picked before; anything else goes through the save dialog
    let target = path !== null && allowedProjectPaths.has(resolve(path)) ? resolve(path) : null;
    if (!target || saveAs) {
      const r = await dialog.showSaveDialog(win!, { defaultPath: `${project.meta.id}${PROJECT_EXTENSION}`, filters: [PROJECT_FILTER] });
      if (r.canceled || !r.filePath) return null;
      target = resolve(r.filePath);
      allowedProjectPaths.add(target);
    }
    const copy = await writeProjectFile(target, project, audioAbs);
    await clearRecovery(); // the work is safe on disk now
    return { path: target, project: copy };
  }),
);

ipcMain.handle("project:validate", (_e, projectArg: unknown) => {
  try {
    return validateProject(arg.project(projectArg));
  } catch (e) {
    return [{ code: "E_SCHEMA", path: "project", message: (e as Error).message }];
  }
});

ipcMain.handle("cover:open", () =>
  guard(async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ["openFile"], filters: [COVER_FILTER], title: "Choose a cover image" });
    if (r.canceled || !r.filePaths[0]) return null;
    return readCover(r.filePaths[0]);
  }),
);

ipcMain.handle("export:zip", (_e, projectArg: unknown, audioArg: unknown, includeAudioArg: unknown) =>
  guard(async () => {
    const project = arg.project(projectArg);
    const audioAbs = arg.str(audioArg, "audio path");
    const includeAudio = arg.bool(includeAudioArg, "includeAudio");
    const abs = requireAllowedAudio(audioAbs);
    const audio = new Uint8Array(await readFile(abs));
    const projectForExport: ProjectFile = { ...project, audio: project.audio ? { ...project.audio, path: abs } : null };
    const cover = project.cover ? new Uint8Array(await readFile(requireAllowedCover(project.cover.path))) : null;
    const result = exportPackage(projectForExport, audio, { includeAudio, cover }); // throws (blocks) on any validation issue
    const r = await dialog.showSaveDialog(win!, { defaultPath: result.fileName, filters: [ZIP_FILTER] });
    if (r.canceled || !r.filePath) return null;
    await writeFile(r.filePath, result.zip);
    shell.showItemInFolder(r.filePath);
    return { path: r.filePath, fileName: result.fileName, sha256: result.sha256 };
  }),
);

// ------------------------------------------------------------------ IPC: mods

ipcMain.handle("settings:get", () => loadSettings());
// The UI may only change the index address here; folders are set through their own pickers.
ipcMain.handle("settings:set", (_e, s: unknown) => {
  if (!s || typeof s !== "object" || Object.keys(s).some((k) => k !== "indexUrl")) throw new Error("invalid request: only indexUrl can be set");
  const next = { ...loadSettings(), indexUrl: arg.indexUrl((s as { indexUrl?: unknown }).indexUrl ?? "") };
  saveSettings(next);
  return next;
});
ipcMain.handle("settings:chooseSongsRoot", () =>
  guard(async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ["openDirectory", "createDirectory"], title: "Choose the CustomSongs folder" });
    if (r.canceled || !r.filePaths[0]) return null;
    const next = { ...loadSettings(), songsRoot: r.filePaths[0] };
    saveSettings(next);
    return next;
  }),
);

// ---- adding a different file of the same song (SPEC §5.5)

const MEASURE_TIMEOUT_MS = 60_000;
let measureSeq = 0;
/** Lengths the renderer was asked for and has not answered yet, by request number. */
const measuring = new Map<number, (lengthMs: unknown) => void>();
ipcMain.on("audio:measured", (_e, id: unknown, lengthMs: unknown) => measuring.get(id as number)?.(lengthMs));

/** Audio is decoded in the renderer: the editor measured `durationMs` with the same Web Audio decoder. */
async function measureAudio(audio: Uint8Array): Promise<number> {
  const id = ++measureSeq;
  let timer: NodeJS.Timeout | undefined;
  try {
    const answer = await new Promise<unknown>((resolve, reject) => {
      measuring.set(id, resolve);
      timer = setTimeout(() => reject(new Error("reading the audio file took too long")), MEASURE_TIMEOUT_MS);
      win!.webContents.send("audio:measure", id, audio);
    });
    if (answer === null) throw new Error("this file could not be read as music — choose an OGG, MP3 or WAV file");
    return arg.audioLength(answer);
  } finally {
    clearTimeout(timer);
    measuring.delete(id);
  }
}

const otherAudio: OtherAudio = {
  measure: measureAudio,
  confirm: async ({ title, durationMs, expectedMs }) => {
    const answer = await dialog.showMessageBox(win!, {
      type: "question",
      buttons: ["Use This File", "Cancel"],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      message: `Use this file for “${title}”?`,
      detail:
        `It is not the same file the map was made with. Its length fits: ${formatLength(durationMs)}, and the original is ${formatLength(expectedMs)}.\n\n` +
        "Use it only if it is the same recording. If the music starts earlier or later than in the original, the notes will be off the beat. " +
        "You can check that with “Open in editor” and pick another file with “Change Audio”.",
    });
    return answer.response === 0;
  },
};

ipcMain.handle("mods:index", (_e, force: unknown) => guard(() => manager(uiNet()).getIndex({ forceRefresh: force === true })));
ipcMain.handle("mods:cancel", () => {
  modsAbort?.abort();
  modsAbort = null;
});
// Read-only: recovery runs at startup and inside each install under the CustomSongs lock (SPEC §5.3),
// so refreshing the list can never delete the staging folder of an install in progress.
ipcMain.handle("mods:installed", () => guard(() => manager().listInstalled()));
ipcMain.handle("mods:install", (_e, idArg: unknown, variantArg: unknown) =>
  guard(async () => {
    const id = arg.songId(idArg);
    const variant = arg.oneOf(variantArg, "variant", ["full", "noaudio"] as const);
    const m = manager(uiNet());
    const { index } = await m.getIndex();
    return m.installFromIndex(index, id, variant);
  }),
);
ipcMain.handle("mods:installZip", () =>
  guard(async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ["openFile"], filters: [ZIP_FILTER] });
    if (r.canceled || !r.filePaths[0]) return null;
    return manager().installFromZipFile(r.filePaths[0]);
  }),
);
ipcMain.handle("mods:update", (_e, idArg: unknown, pickAudioArg: unknown) =>
  guard(async () => {
    const id = arg.songId(idArg);
    const pickAudio = arg.bool(pickAudioArg, "pickAudio");
    let audioPath: string | undefined;
    if (pickAudio) {
      const r = await dialog.showOpenDialog(win!, { properties: ["openFile"], filters: [AUDIO_FILTER], title: `Choose audio for updating ${id}` });
      if (r.canceled || !r.filePaths[0]) return null; // cancelled: the installed version stays as it is
      audioPath = r.filePaths[0];
    }
    const m = manager(uiNet());
    const { index } = await m.getIndex({ forceRefresh: true });
    return (await m.update(index, id, { audioPath, other: otherAudio })) ?? null;
  }),
);
ipcMain.handle("mods:fillAudio", (_e, idArg: unknown) =>
  guard(async () => {
    const id = arg.songId(idArg);
    const r = await dialog.showOpenDialog(win!, { properties: ["openFile"], filters: [AUDIO_FILTER], title: `Choose the music for ${id}` });
    if (r.canceled || !r.filePaths[0]) return null;
    return manager().fillAudio(id, r.filePaths[0], otherAudio);
  }),
);
ipcMain.handle("mods:remove", (_e, idArg: unknown) =>
  guard(async () => {
    const id = arg.songId(idArg);
    const answer = await dialog.showMessageBox(win!, {
      type: "warning",
      buttons: ["Remove", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      message: `Remove the song ${id}?`,
      detail: "The song folder will be deleted from CustomSongs.",
    });
    if (answer.response !== 0) throw new Error("Cancelled");
    await manager().remove(id);
    return true as const;
  }),
);

// ------------------------------------------------------------------ IPC: Maestro (VR) tab

registerGameIpc({ win: () => win, loadSettings, saveSettings, manager });

// ------------------------------------------------------------------ smoke test (D2, automated)

ipcMain.handle("smoke:info", async () => {
  if (!SMOKE) return { enabled: false, fixtures: [] };
  const fixtures: Array<{ name: string; bytes: ArrayBuffer }> = [];
  const wav = makeSineWav({ durationMs: 1500, freq: 440, sampleRate: 22050 });
  fixtures.push({ name: "synthetic.wav", bytes: wav.buffer.slice(0) as ArrayBuffer });
  for (const f of ["synthetic.ogg", "synthetic.mp3"]) {
    const p = join(app.getAppPath(), "fixtures", "audio", f);
    if (existsSync(p)) {
      const b = readFileSync(p);
      fixtures.push({ name: f, bytes: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer });
    }
  }
  return { enabled: true, fixtures };
});

ipcMain.handle("smoke:shot", async (_e, name: string) => {
  if (!SMOKE || !/^[a-z0-9-]+$/.test(name)) return false;
  win!.showInactive();
  await new Promise((r) => setTimeout(r, 600));
  const img = await win!.webContents.capturePage();
  const out = join(app.getAppPath(), "out");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `smoke-${name}.png`), img.toPNG());
  return true;
});

ipcMain.on("smoke:report", async (_e, report: { ok: boolean }) => {
  const out = join(app.getAppPath(), "out");
  mkdirSync(out, { recursive: true });
  try {
    win!.showInactive(); // hidden windows do not repaint; show briefly so the capture is current
    await new Promise((r) => setTimeout(r, 600));
    const img = await win!.webContents.capturePage();
    writeFileSync(join(out, "smoke-screenshot.png"), img.toPNG());
  } catch (e) {
    console.error("screenshot failed", e);
  }
  writeFileSync(join(out, "smoke-report.json"), JSON.stringify(report, null, 2));
  console.log("SMOKE REPORT", JSON.stringify(report));
  app.exit(report.ok ? 0 : 1);
});

// ------------------------------------------------------------------ window

/**
 * The app has its own menus, so Electron's default bar (File, Edit, View, Window) is replaced by a hidden one that
 * only keeps useful keys: page zoom and full screen. Reload is left out on purpose: it would drop unsaved work.
 */
function setMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([{
    label: "View",
    submenu: [{ role: "zoomIn" }, { role: "zoomIn", accelerator: "CommandOrControl+=", visible: false }, { role: "zoomOut" }, { role: "resetZoom" }, { role: "togglefullscreen" }, ...(app.isPackaged ? [] : [{ role: "toggleDevTools" } as const])],
  }]));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960, // below this the editor's bars would take more room than the timeline
    minHeight: 600,
    show: !SMOKE,
    title: "Maestro Custom Songs",
    icon: join(__dirname, "icon.png"),
    backgroundColor: "#15171c",
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  // The renderer blocks unload while the project has unsaved changes; Electron would then silently refuse to close.
  win.webContents.on("will-prevent-unload", (e) => {
    const choice = dialog.showMessageBoxSync(win!, {
      type: "question",
      buttons: ["Save", "Don't Save", "Cancel"],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
      title: "Unsaved changes",
      message: "Save the changes to this project before closing?",
      detail: "If you don't save, your changes since the last save are lost.",
    });
    if (choice === 1) {
      void clearRecovery();
      e.preventDefault(); // ignore the renderer's objection: close now
    } else if (choice === 0) win!.webContents.send("app:save-and-close");
  });
  void win.loadFile(join(__dirname, "index.html"));
  if (SMOKE) setTimeout(() => {
    console.error("SMOKE TIMEOUT");
    app.exit(2);
  }, Number(process.env.MCS_SMOKE_TIMEOUT_MS) || 60_000); // CI runners are slower: they set a longer limit
}

registerUpdater(() => win, { disabled: SMOKE || !!process.env.MCS_NO_UPDATE_CHECK });

app.whenReady().then(async () => {
  // finish or roll back transactions interrupted by a crash, under the CustomSongs lock
  try {
    await manager().recover();
  } catch (e) {
    console.error("recovery failed", e);
  }
  setMenu();
  createWindow();
});
app.on("window-all-closed", () => app.quit());
