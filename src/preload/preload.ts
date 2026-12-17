import { contextBridge, ipcRenderer } from "electron";
import type { McsApi } from "../shared/api";

const call = (ch: string) => (...args: unknown[]) => ipcRenderer.invoke(ch, ...args);

const api: McsApi = {
  openAudio: call("audio:open") as McsApi["openAudio"],
  openProject: call("project:open") as McsApi["openProject"],
  saveProject: call("project:save") as McsApi["saveProject"],
  validateProject: call("project:validate") as McsApi["validateProject"],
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
  modsRemove: call("mods:remove") as McsApi["modsRemove"],
  smokeReport: (r) => ipcRenderer.send("smoke:report", r),
  isSmokeTest: call("smoke:info") as McsApi["isSmokeTest"],
};

contextBridge.exposeInMainWorld("mcs", api);
