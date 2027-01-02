import type { ValidationIssue } from "../core/errors";
import type { IndexResult, InstalledSong, InstallReceipt } from "../core/manager/modManager";
import type { ProjectFile } from "../core/project";
import type { EnsembleId } from "../core/ensemble";
import type { GameReceipt, GameStatus } from "../../unreal-adapter/src/game-installer";
import type { SongRow } from "../../unreal-adapter/src/song-states";
import type { SteamGame } from "../../unreal-adapter/src/steam";
import type { LogEntry } from "../../unreal-adapter/src/event-log";

export interface AudioFilePayload {
  path: string;
  name: string;
  bytes: ArrayBuffer;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string; code?: string; issues?: ValidationIssue[]; details?: Record<string, unknown> };

/** Where the app's own update stands (only the installed app can update itself). */
export interface UpdateStatus {
  state: "unsupported" | "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "error";
  /** Version running now. */
  version: string;
  latest?: string;
  notes?: string;
  percent?: number;
  error?: string;
}

export interface Settings {
  songsRoot: string;
  indexUrl: string;
  /** Maestro install folder (...\\steamapps\\common\\Maestro). */
  gameRoot?: string;
  /** Song ids left out of the game pak. */
  disabledSongs?: string[];
  /** True when songs changed since the last pak build. */
  buildPending?: boolean;
  /** Rebuild the pak in the background after song changes (never installs by itself). */
  autoRebuild?: boolean;
  orchestraMode?: "reference" | "copy" | "idle";
  /** Who performs a song on the stage, by song id; the default orchestra is not stored. */
  ensembles?: Record<string, EnsembleId>;
  ffmpegPath?: string;
}

export interface GameOverview {
  gameRoot: string;
  status: GameStatus | null;
  songs: SongRow[];
  building: boolean;
  buildPending: boolean;
  lastBuild: { ok: boolean; pakSha256?: string; error?: string; warnings: string[]; pakPath: string } | null;
  ffmpeg: boolean;
  autoRebuild: boolean;
  orchestraMode: "reference" | "copy" | "idle";
  ensembles: Record<string, EnsembleId>;
}

export interface GameProgress {
  step: string;
  done: number;
  total: number;
}

/** Everything the renderer may ask the main process to do (exposed by preload as window.mcs). */
export interface OpenedProject {
  project: ProjectFile;
  /** The .mcsproj file, or null when a song package was opened (Save then asks where to save). */
  path: string | null;
  audio: AudioFilePayload | null;
  /** File or folder it came from, for messages. */
  source: string;
  warnings: string[];
  /** Thumbnail of the project's cover image, when it has one. */
  coverDataUrl?: string | null;
}

/** What a file dropped on the window turned into. */
export type DroppedResult =
  | { kind: "audio"; audio: AudioFilePayload }
  | { kind: "project"; opened: OpenedProject }
  | { kind: "cover"; path: string; dataUrl: string }
  | { kind: "installed"; id: string; version: string };

export interface McsApi {
  openAudio(): Promise<Result<AudioFilePayload | null>>;
  /** Opens a .mcsproj project or a song package ZIP (a package opens as a new, unsaved project). */
  openProject(): Promise<Result<OpenedProject | null>>;
  /** Opens an installed song (CustomSongs/<id>) as a new, unsaved project. */
  openSongInEditor(id: string): Promise<Result<OpenedProject>>;
  /** Picks a PNG/JPEG cover; returns its absolute path and a thumbnail data URL. */
  openCover(): Promise<Result<{ path: string; dataUrl: string } | null>>;
  /** Handles a file dropped on the window: in the editor audio/ZIP/project/cover, on the Mods tab a ZIP to install. */
  openDropped(file: File, target: "editor" | "mods"): Promise<Result<DroppedResult>>;
  /** Builds index.json from exported song ZIPs that will be uploaded to `baseUrl`. */
  buildSongIndex(baseUrl: string): Promise<Result<{ path: string; songs: number; packages: number; skipped: Array<{ fileName: string; reason: string }> } | null>>;
  saveProject(project: ProjectFile, path: string | null, audioAbsPath: string | null, saveAs: boolean): Promise<Result<{ path: string; project: ProjectFile } | null>>;
  validateProject(project: ProjectFile): Promise<ValidationIssue[]>;
  /** Keeps a recovery copy of unsaved work (audio and cover only if the user chose them). */
  autosaveProject(project: ProjectFile, audioAbsPath: string | null, originalPath: string | null): Promise<Result<true>>;
  clearAutosave(): Promise<Result<true>>;
  /** Unsaved work left by a crash or a forced close, if any. */
  getRecovery(): Promise<{ savedAt: number; title: string; originalPath: string | null } | null>;
  openRecovery(): Promise<Result<OpenedProject>>;
  /** The close prompt chose "Save": save, then call closeWindow. */
  onSaveAndClose(cb: () => void): void;
  closeWindow(): Promise<void>;
  updateStatus(): Promise<UpdateStatus>;
  checkForUpdates(): Promise<UpdateStatus>;
  downloadUpdate(): Promise<UpdateStatus>;
  installUpdate(): Promise<void>;
  onUpdateStatus(cb: (s: UpdateStatus) => void): void;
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
  /** Asks for a file and adds it; a file other than the mapper's own is measured and confirmed first (SPEC §5.5). */
  modsFillAudio(id: string): Promise<Result<InstallReceipt | null>>;
  /** The main process asks for the decoded length (ms) of a file; a rejected promise means it is not readable audio. */
  onMeasureAudio(measure: (bytes: ArrayBuffer) => Promise<number>): void;
  modsRemove(id: string): Promise<Result<true>>;
  /** Cancels the index fetch, download or update in progress (it then fails with E_CANCELLED). */
  modsCancel(): Promise<void>;
  /** Download progress of the current Mods tab operation (total is the size from the index). */
  onModsProgress(cb: (p: { received: number; total: number }) => void): void;

  gameOverview(): Promise<Result<GameOverview>>;
  gameDetect(): Promise<Result<{ found: SteamGame[]; overview: GameOverview }>>;
  gameChooseFolder(): Promise<Result<GameOverview | null>>;
  gameSetSongEnabled(id: string, enabled: boolean): Promise<Result<GameOverview>>;
  gameSetOptions(o: { autoRebuild?: boolean; orchestraMode?: Settings["orchestraMode"] }): Promise<Result<GameOverview>>;
  /** The performers the player picked, by song id. */
  gameEnsembles(): Promise<Result<Record<string, EnsembleId>>>;
  gameSetEnsemble(id: string, ensemble: EnsembleId): Promise<Result<Record<string, EnsembleId>>>;
  gameSongsChanged(): Promise<Result<true>>;
  gameRebuild(): Promise<Result<GameOverview>>;
  gameInstall(): Promise<Result<GameReceipt>>;
  gameUninstall(): Promise<Result<true>>;
  gameRepair(): Promise<Result<{ recovered: string; action: string }>>;
  gameRestore(): Promise<Result<GameReceipt>>;
  gameLaunch(): Promise<Result<true>>;
  gameLogs(): Promise<Result<{ entries: LogEntry[]; file: string }>>;
  gameOpenLogsFolder(): Promise<Result<true>>;
  gameDiagnostics(): Promise<Result<string>>;
  onGameProgress(cb: (p: GameProgress) => void): void;
  /** Maestro's own songs (read-only, from the installed game). */
  gameListOriginalSongs(): Promise<Result<Array<{ track: string; title: string; composer: string; collection: string }>>>;
  /** Opens a game song in the editor as a study copy (all four difficulties, with the game audio in memory). */
  gameOpenOriginalSong(track: string): Promise<Result<OpenedProject>>;

  smokeReport(report: unknown): void;
  smokeShot(name: string): Promise<boolean>;
  isSmokeTest(): Promise<{ enabled: boolean; fixtures: Array<{ name: string; bytes: ArrayBuffer }> }>;
}

declare global {
  interface Window {
    mcs: McsApi;
  }
}
