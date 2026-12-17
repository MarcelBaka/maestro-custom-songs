import type { ValidationIssue } from "../core/errors";
import type { IndexResult, InstalledSong, InstallReceipt } from "../core/manager/modManager";
import type { ProjectFile } from "../core/project";

export interface AudioFilePayload {
  path: string;
  name: string;
  bytes: ArrayBuffer;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string; code?: string; issues?: ValidationIssue[]; details?: Record<string, unknown> };

export interface Settings {
  songsRoot: string;
  indexUrl: string;
}

/** Everything the renderer may ask the main process to do (exposed by preload as window.mcs). */
export interface McsApi {
  openAudio(): Promise<Result<AudioFilePayload | null>>;
  openProject(): Promise<Result<{ project: ProjectFile; path: string; audio: AudioFilePayload | null } | null>>;
  saveProject(project: ProjectFile, path: string | null, audioAbsPath: string | null, saveAs: boolean): Promise<Result<{ path: string; project: ProjectFile } | null>>;
  validateProject(project: ProjectFile): Promise<ValidationIssue[]>;
  exportZip(project: ProjectFile, audioAbsPath: string, includeAudio: boolean): Promise<Result<{ path: string; fileName: string; sha256: string } | null>>;

  getSettings(): Promise<Settings>;
  setSettings(s: Partial<Settings>): Promise<Settings>;
  chooseSongsRoot(): Promise<Result<Settings | null>>;
  modsIndex(force: boolean): Promise<Result<IndexResult>>;
  modsInstalled(): Promise<Result<InstalledSong[]>>;
  modsInstall(id: string, variant: "full" | "noaudio"): Promise<Result<InstallReceipt>>;
  modsInstallZip(): Promise<Result<InstallReceipt | null>>;
  /** pickAudio: ask for the audio file the new release needs (null result = cancelled, nothing changed). */
  modsUpdate(id: string, pickAudio: boolean): Promise<Result<InstallReceipt | null>>;
  modsFillAudio(id: string): Promise<Result<InstallReceipt | null>>;
  modsRemove(id: string): Promise<Result<true>>;

  smokeReport(report: unknown): void;
  isSmokeTest(): Promise<{ enabled: boolean; fixtures: Array<{ name: string; bytes: ArrayBuffer }> }>;
}

declare global {
  interface Window {
    mcs: McsApi;
  }
}
