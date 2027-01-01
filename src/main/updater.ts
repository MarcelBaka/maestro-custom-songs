import { app, ipcMain, type BrowserWindow } from "electron";
import { autoUpdater } from "electron-updater";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { updateProblem } from "../core/update-text";
import type { UpdateStatus } from "../shared/api";

/**
 * Update checks against the GitHub releases of the project (electron-updater, settings in package.json "build.publish").
 * The app checks a few seconds after start and on request; it never downloads or installs without the user's click.
 * Only the installed app can update itself: npm start and the portable folder have no update metadata.
 */
export function registerUpdater(win: () => BrowserWindow | null, opts: { disabled: boolean }) {
  // the installer writes this file; the portable folder (npm run package) is packaged too, but has none
  const installed = app.isPackaged && existsSync(join(process.resourcesPath, "app-update.yml"));
  let status: UpdateStatus = { state: installed && !opts.disabled ? "idle" : "unsupported", version: app.getVersion() };
  const send = (s: Partial<UpdateStatus>) => {
    status = { ...status, ...s };
    win()?.webContents.send("update:status", status);
  };
  const supported = status.state !== "unsupported";
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.on("checking-for-update", () => send({ state: "checking", error: undefined }));
  autoUpdater.on("update-available", (i) => send({ state: "available", latest: i.version, notes: typeof i.releaseNotes === "string" ? i.releaseNotes : undefined }));
  autoUpdater.on("update-not-available", (i) => send({ state: "current", latest: i.version }));
  autoUpdater.on("download-progress", (p) => send({ state: "downloading", percent: Math.round(p.percent) }));
  autoUpdater.on("update-downloaded", (i) => send({ state: "ready", latest: i.version }));
  autoUpdater.on("error", (e) => {
    const msg = String(e?.message ?? e);
    console.error("update check failed:", msg);
    send({ state: "error", error: updateProblem(msg) });
  });

  const check = async () => {
    if (!supported) return status;
    try {
      await autoUpdater.checkForUpdates();
    } catch {
      /* reported through the "error" event */
    }
    return status;
  };
  ipcMain.handle("update:status", () => status);
  ipcMain.handle("update:check", () => check());
  ipcMain.handle("update:download", async () => {
    if (status.state !== "available") return status;
    send({ state: "downloading", percent: 0 });
    try {
      await autoUpdater.downloadUpdate();
    } catch {
      /* reported through the "error" event */
    }
    return status;
  });
  ipcMain.handle("update:install", () => {
    // quits the app (the unsaved-changes prompt still runs), installs and starts the new version
    if (status.state === "ready") setImmediate(() => autoUpdater.quitAndInstall(false, true));
  });
  if (supported) setTimeout(() => void check(), 5000);
}
