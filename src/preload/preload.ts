import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { McsApi } from "../shared/api";

const call = (ch: string) => (...args: unknown[]) => ipcRenderer.invoke(ch, ...args);

const api: McsApi = {
  openAudio: call("audio:open") as McsApi["openAudio"],
  openProject: call("project:open") as McsApi["openProject"],
  openSongInEditor: call("project:openSong") as McsApi["openSongInEditor"],
  openCover: call("cover:open") as McsApi["openCover"],
  // the path is resolved here, from a File the user really dropped; the renderer cannot pass a path itself
  openDropped: (file, target) => {
    const path = webUtils.getPathForFile(file);
    if (!path) return Promise.resolve({ ok: false as const, error: "this item cannot be opened (drop a file from a folder)" });
    return ipcRenderer.invoke("drop:open", path, target);
  },
  buildSongIndex: call("index:build") as McsApi["buildSongIndex"],
  saveProject: call("project:save") as McsApi["saveProject"],
  validateProject: call("project:validate") as McsApi["validateProject"],
  autosaveProject: call("project:autosave") as McsApi["autosaveProject"],
  clearAutosave: call("project:clearAutosave") as McsApi["clearAutosave"],
  getRecovery: call("project:recovery") as McsApi["getRecovery"],
  openRecovery: call("project:openRecovery") as McsApi["openRecovery"],
  onSaveAndClose: (cb) => { ipcRenderer.on("app:save-and-close", () => cb()); },
  closeWindow: call("app:close") as McsApi["closeWindow"],
  updateStatus: call("update:status") as McsApi["updateStatus"],
  checkForUpdates: call("update:check") as McsApi["checkForUpdates"],
  downloadUpdate: call("update:download") as McsApi["downloadUpdate"],
  installUpdate: call("update:install") as McsApi["installUpdate"],
  onUpdateStatus: (cb) => { ipcRenderer.on("update:status", (_e, s) => cb(s)); },
  exportZip: call("export:zip") as McsApi["exportZip"],
  getSettings: call("settings:get") as McsApi["getSettings"],
  setSettings: call("settings:set") as McsApi["setSettings"],
  chooseSongsRoot: call("settings:chooseSongsRoot") as McsApi["chooseSongsRoot"],
  modsIndex: call("mods:index") as McsApi["modsIndex"],
  modsInstalled: call("mods:installed") as McsApi["modsInstalled"],
  modsInstall: call("mods:install") as McsApi["modsInstall"],
  modsInstallZip: call("mods:installZip") as McsApi["modsInstallZip"],
  modsUpdate: call("mods:update") as McsApi["modsUpdate"],
  modsFillAudio: call("mods:fillAudio") as McsApi["modsFillAudio"],
  onMeasureAudio: (measure) => {
    ipcRenderer.on("audio:measure", (_e, id: number, audio: Uint8Array) => {
      const bytes = audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.byteLength) as ArrayBuffer;
      measure(bytes).then((ms) => ms, () => null).then((ms) => ipcRenderer.send("audio:measured", id, ms));
    });
  },
  modsRemove: call("mods:remove") as McsApi["modsRemove"],
  modsCancel: call("mods:cancel") as McsApi["modsCancel"],
  onModsProgress: (cb) => { ipcRenderer.on("mods:progress", (_e, p) => cb(p)); },
  gameOverview: call("game:overview") as McsApi["gameOverview"],
  gameDetect: call("game:detect") as McsApi["gameDetect"],
  gameChooseFolder: call("game:chooseFolder") as McsApi["gameChooseFolder"],
  gameEnsembles: call("game:ensembles") as McsApi["gameEnsembles"],
  gameSetEnsemble: call("game:setEnsemble") as McsApi["gameSetEnsemble"],
  gameSetSongEnabled: call("game:setSongEnabled") as McsApi["gameSetSongEnabled"],
  gameSetOptions: call("game:setOptions") as McsApi["gameSetOptions"],
  gameSongsChanged: call("game:songsChanged") as McsApi["gameSongsChanged"],
  gameRebuild: call("game:rebuild") as McsApi["gameRebuild"],
  gameInstall: call("game:install") as McsApi["gameInstall"],
  gameUninstall: call("game:uninstall") as McsApi["gameUninstall"],
  gameRepair: call("game:repair") as McsApi["gameRepair"],
  gameRestore: call("game:restore") as McsApi["gameRestore"],
  gameLaunch: call("game:launch") as McsApi["gameLaunch"],
  gameLogs: call("game:logs") as McsApi["gameLogs"],
  gameOpenLogsFolder: call("game:openLogsFolder") as McsApi["gameOpenLogsFolder"],
  gameDiagnostics: call("game:diagnostics") as McsApi["gameDiagnostics"],
  onGameProgress: (cb) => { ipcRenderer.on("game:progress", (_e, p) => cb(p)); },
  gameListOriginalSongs: call("game:listOriginalSongs") as McsApi["gameListOriginalSongs"],
  gameOpenOriginalSong: call("game:openOriginalSong") as McsApi["gameOpenOriginalSong"],
  smokeReport: (r) => ipcRenderer.send("smoke:report", r),
  smokeShot: call("smoke:shot") as McsApi["smokeShot"],
  isSmokeTest: call("smoke:info") as McsApi["isSmokeTest"],
};

contextBridge.exposeInMainWorld("mcs", api);
