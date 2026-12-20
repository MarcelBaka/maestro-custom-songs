/**
 * Installs the generated pak into Maestro's Content/Paks/~mods folder (SPEC §7, UNREAL_INTEGRATION.md
 * stage E). Rules:
 *  - only our own file (MaestroCustomSongs_P.pak whose SHA-256 matches our receipt) is ever written or
 *    deleted; original pakchunk archives and other mods are never touched;
 *  - nothing happens while the game runs, for an unprofiled build, or for a pak that fails validation;
 *  - every swap is journaled (copy → verify → atomic rename) and recoverable; installed versions are kept
 *    as backups for restore/repair; the player's save folder is copied once before the first install.
 * State (receipt, journal, backups, log) lives in the app's data folder, not in the game.
 */
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { withSongsLock } from "../../src/core/manager/lock";
import { BASE_CATALOG } from "./catalog-probe";
import { MOD_ROOT } from "./asset-generator";
import { EventLog } from "./event-log";
import { GameAssets, toGamePath } from "./game-assets";
import { fingerprintBuild, KNOWN_BUILDS, resolveLayout, type BuildFingerprint, type BuildProfile } from "./game-detector";
import { getProfile } from "./gesture-mapper";
import { readPakIndex } from "./pak/reader";
import { validatePak } from "./validator";

export const MOD_PAK_NAME = "MaestroCustomSongs_P.pak";
export const MAESTRO_PROCESSES = ["Maestro-Win64-Shipping.exe", "Maestro.exe"];

export type GameInstallErrorCode =
  | "E_GAME_NOT_FOUND"
  | "E_GAME_RUNNING"
  | "E_INCOMPATIBLE_BUILD"
  | "E_FOREIGN_PAK"
  | "E_MODIFIED_PAK"
  | "E_MOD_CONFLICT"
  | "E_PAK_INVALID"
  | "E_NOT_INSTALLED"
  | "E_NO_BACKUP";

export class GameInstallError extends Error {
  constructor(readonly code: GameInstallErrorCode, message: string, readonly details: Record<string, unknown> = {}) {
    super(message);
    this.name = "GameInstallError";
  }
}

export type CompatState = "NOT_FOUND" | "INCOMPATIBLE_BUILD" | "COMPATIBLE_STATIC" | "IN_GAME_VERIFIED";
export type ModState = "NOT_INSTALLED" | "INSTALLED" | "INSTALLED_STALE" | "MISSING" | "MODIFIED" | "FOREIGN";

export interface GameReceipt {
  pakSha256: string;
  pakSize: number;
  installedAt: string;
  steamBuildId?: string;
  exeSha256: string;
  songs: Array<{ id: string; title: string }>;
  backup: string;
}

export interface ModConflict {
  pak: string;
  kind: "catalog" | "mod-root" | "unreadable";
  detail: string;
}

export interface BackupInfo {
  file: string;
  sha256: string;
  size: number;
  createdAt: string;
  current: boolean;
}

export interface GameStatus {
  installDir: string;
  compat: CompatState;
  fingerprint?: Pick<BuildFingerprint, "steamBuildId" | "exeSha256" | "engineMarker">;
  profile?: BuildProfile;
  running: boolean;
  mod: { state: ModState; path: string; sha256?: string; receipt?: GameReceipt };
  conflicts: ModConflict[];
  backups: BackupInfo[];
}

interface Journal {
  txId: string;
  state: "copied" | "swapping";
  newSha: string;
  receipt: GameReceipt;
}

export interface GameInstallerOptions {
  gameRoot: string;
  stateDir: string;
  knownBuilds?: BuildProfile[];
  isGameRunning?: () => boolean;
  /** Where the player's saves live (copied once before the first install). */
  saveGamesDir?: string | null;
  log?: EventLog;
  /** Test hook: throwing simulates a crash after that step. */
  onStep?: (step: "copied" | "journal-swapping" | "swapped") => void;
  keepBackups?: number;
  /** Pak validation before install; defaults to the full validator against the local game. */
  validate?: (pakPath: string, profile: BuildProfile) => { ok: boolean; errors: string[] };
}

export function sha256OfFile(path: string): Promise<string> {
  return new Promise((res, rej) => {
    const h = createHash("sha256");
    createReadStream(path).on("data", (d) => h.update(d)).on("error", rej).on("end", () => res(h.digest("hex")));
  });
}

/**
 * True when Maestro is running — and also when the process list cannot be read: changing mods under a running
 * game is the risk this check exists for, so an unknown state blocks instead of allowing (fail closed).
 */
export function isMaestroRunning(): boolean {
  if (process.platform !== "win32") return false;
  try {
    const out = execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).toLowerCase();
    return MAESTRO_PROCESSES.some((p) => out.includes(`"${p.toLowerCase()}"`));
  } catch {
    return true;
  }
}

export class GameInstaller {
  readonly log: EventLog;
  readonly layout: ReturnType<typeof resolveLayout>;
  readonly modsDir: string;
  readonly target: string;
  private readonly tmp: string;
  private readonly receiptPath: string;
  private readonly journalPath: string;
  readonly backupsDir: string;
  private readonly saveBackupsDir: string;

  constructor(private readonly opts: GameInstallerOptions) {
    this.layout = resolveLayout(opts.gameRoot);
    this.modsDir = join(this.layout.pakDir, "~mods");
    this.target = join(this.modsDir, MOD_PAK_NAME);
    this.tmp = `${this.target}.mcs-new`;
    this.receiptPath = join(opts.stateDir, "game-receipt.json");
    this.journalPath = join(opts.stateDir, "game-tx.json");
    this.backupsDir = join(opts.stateDir, "pak-backups");
    this.saveBackupsDir = join(opts.stateDir, "save-backups");
    this.log = opts.log ?? new EventLog(join(opts.stateDir, "logs", "unreal.log"));
  }

  private running(): boolean {
    return (this.opts.isGameRunning ?? isMaestroRunning)();
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    return withSongsLock(this.opts.stateDir, fn);
  }

  readReceipt(): GameReceipt | undefined {
    try {
      return JSON.parse(readFileSync(this.receiptPath, "utf8")) as GameReceipt;
    } catch {
      return undefined;
    }
  }

  // ------------------------------------------------------------ status

  async fingerprint(): Promise<BuildFingerprint> {
    if (!existsSync(this.layout.exe)) throw new GameInstallError("E_GAME_NOT_FOUND", `Maestro not found in ${this.opts.gameRoot}`);
    return fingerprintBuild(this.opts.gameRoot);
  }

  profileFor(fp: Pick<BuildFingerprint, "steamBuildId" | "exeSha256">): BuildProfile | undefined {
    return (this.opts.knownBuilds ?? KNOWN_BUILDS).find((b) => b.exeSha256 === fp.exeSha256 && (!fp.steamBuildId || b.steamBuildId === fp.steamBuildId));
  }

  /** Other paks (not pakchunk*, not ours) that override the catalog or touch our mod root. */
  findConflicts(): ModConflict[] {
    const out: ModConflict[] = [];
    if (!existsSync(this.layout.pakDir)) return out;
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : e.name.toLowerCase().endsWith(".pak") ? [join(dir, e.name)] : []));
    for (const p of walk(this.layout.pakDir)) {
      const name = basename(p);
      if (/^pakchunk\d+/i.test(name) || p.toLowerCase() === this.target.toLowerCase()) continue;
      const rel = relative(this.layout.pakDir, p);
      try {
        const idx = readPakIndex(p);
        const paths = idx.entries.map((e) => toGamePath(idx.mountPoint, e.path).toLowerCase());
        if (paths.some((x) => x.startsWith(BASE_CATALOG.toLowerCase() + "."))) out.push({ pak: rel, kind: "catalog", detail: `also overrides ${BASE_CATALOG}` });
        if (paths.some((x) => x.startsWith(MOD_ROOT.toLowerCase() + "/"))) out.push({ pak: rel, kind: "mod-root", detail: `contains files under ${MOD_ROOT}` });
      } catch (e) {
        out.push({ pak: rel, kind: "unreadable", detail: (e as Error).message });
      }
    }
    return out;
  }

  listBackups(currentSha?: string): BackupInfo[] {
    if (!existsSync(this.backupsDir)) return [];
    return readdirSync(this.backupsDir)
      .filter((n) => n.endsWith(".pak"))
      .map((n) => {
        const meta = join(this.backupsDir, `${n}.json`);
        const m = existsSync(meta) ? (JSON.parse(readFileSync(meta, "utf8")) as { sha256: string; createdAt: string }) : { sha256: "", createdAt: "" };
        return { file: join(this.backupsDir, n), sha256: m.sha256, size: statSync(join(this.backupsDir, n)).size, createdAt: m.createdAt, current: !!currentSha && m.sha256 === currentSha };
      })
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  private async modState(currentExe?: string): Promise<GameStatus["mod"]> {
    const receipt = this.readReceipt();
    if (!existsSync(this.target)) return { state: receipt ? "MISSING" : "NOT_INSTALLED", path: this.target, receipt };
    const sha = await sha256OfFile(this.target);
    if (!receipt) return { state: "FOREIGN", path: this.target, sha256: sha };
    if (receipt.pakSha256 !== sha) return { state: "MODIFIED", path: this.target, sha256: sha, receipt };
    if (currentExe && receipt.exeSha256 !== currentExe) return { state: "INSTALLED_STALE", path: this.target, sha256: sha, receipt };
    return { state: "INSTALLED", path: this.target, sha256: sha, receipt };
  }

  async status(): Promise<GameStatus> {
    let fp: BuildFingerprint | undefined;
    try {
      fp = await this.fingerprint();
    } catch {
      fp = undefined;
    }
    const profile = fp ? this.profileFor(fp) : undefined;
    const compat: CompatState = !fp ? "NOT_FOUND" : !profile ? "INCOMPATIBLE_BUILD" : profile.status === "IN_GAME_VERIFIED" ? "IN_GAME_VERIFIED" : "COMPATIBLE_STATIC";
    const mod = await this.modState(fp?.exeSha256);
    return {
      installDir: this.layout.installDir,
      compat,
      fingerprint: fp ? { steamBuildId: fp.steamBuildId, exeSha256: fp.exeSha256, engineMarker: fp.engineMarker } : undefined,
      profile,
      running: fp ? this.running() : false,
      mod,
      conflicts: fp ? this.findConflicts() : [],
      backups: this.listBackups(mod.sha256),
    };
  }

  // ------------------------------------------------------------ recovery

  /** Finishes or rolls back an interrupted swap. Must run under the lock. */
  private async recoverUnlocked(): Promise<"none" | "rolled-back" | "committed"> {
    if (!existsSync(this.journalPath)) {
      if (existsSync(this.tmp)) rmSync(this.tmp, { force: true });
      return "none";
    }
    const j = JSON.parse(readFileSync(this.journalPath, "utf8")) as Journal;
    let outcome: "rolled-back" | "committed" = "rolled-back";
    if (j.state === "swapping" && existsSync(this.target) && (await sha256OfFile(this.target)) === j.newSha) {
      writeFileSync(this.receiptPath, JSON.stringify(j.receipt, null, 2));
      outcome = "committed";
    }
    rmSync(this.tmp, { force: true });
    rmSync(this.journalPath, { force: true });
    this.log.warn("recovered interrupted install", { txId: j.txId, state: j.state, outcome });
    return outcome;
  }

  async recover(): Promise<"none" | "rolled-back" | "committed"> {
    return this.locked(() => this.recoverUnlocked());
  }

  // ------------------------------------------------------------ install

  private assertNotRunning() {
    if (this.running()) throw new GameInstallError("E_GAME_RUNNING", "Maestro is running (or the process list could not be read) — close the game before changing mods");
  }

  private async assertCompatible(): Promise<{ fp: BuildFingerprint; profile: BuildProfile }> {
    const fp = await this.fingerprint();
    const profile = this.profileFor(fp);
    if (!profile) {
      throw new GameInstallError("E_INCOMPATIBLE_BUILD", `Maestro build ${fp.steamBuildId ?? "?"} (exe ${fp.exeSha256.slice(0, 12)}…) is not a known build — the game was probably updated; the adapter must be re-verified before installing`, { steamBuildId: fp.steamBuildId, exeSha256: fp.exeSha256 });
    }
    return { fp, profile };
  }

  private backupSaves() {
    const dir = this.opts.saveGamesDir === undefined ? (process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Maestro", "Saved", "SaveGames") : null) : this.opts.saveGamesDir;
    if (!dir || !existsSync(dir) || (existsSync(this.saveBackupsDir) && readdirSync(this.saveBackupsDir).length)) return;
    const dest = join(this.saveBackupsDir, new Date().toISOString().replace(/[:.]/g, "-"));
    const copied = copyDirSync(dir, dest);
    this.log.info("saved games copied before first install", { from: dir, to: dest, files: copied });
  }

  private storeBackup(source: string, sha: string): string {
    mkdirSync(this.backupsDir, { recursive: true });
    const existing = this.listBackups().find((b) => b.sha256 === sha);
    if (existing) return existing.file;
    const createdAt = new Date().toISOString();
    const file = join(this.backupsDir, `${createdAt.replace(/[:.]/g, "-")}_${sha.slice(0, 12)}.pak`);
    copyFileSync(source, file);
    writeFileSync(`${file}.json`, JSON.stringify({ sha256: sha, createdAt }));
    const keep = this.opts.keepBackups ?? 5;
    for (const old of this.listBackups().slice(keep)) {
      rmSync(old.file, { force: true });
      rmSync(`${old.file}.json`, { force: true });
    }
    return file;
  }

  /**
   * Installs `pakPath` as ~mods/MaestroCustomSongs_P.pak. Validates the pak against the local game first.
   */
  async install(pakPath: string, songs: GameReceipt["songs"], opts: { allowConflicts?: boolean } = {}): Promise<GameReceipt> {
    return this.locked(async () => {
      await this.recoverUnlocked();
      this.assertNotRunning();
      const { fp, profile } = await this.assertCompatible();
      const mod = await this.modState(fp.exeSha256);
      if (mod.state === "FOREIGN") throw new GameInstallError("E_FOREIGN_PAK", `${this.target} exists but was not installed by this app — it will not be overwritten`);
      if (mod.state === "MODIFIED") throw new GameInstallError("E_MODIFIED_PAK", `${this.target} was changed outside this app (SHA-256 differs from the receipt) — remove it manually or restore a backup`);
      const conflicts = this.findConflicts().filter((c) => c.kind !== "unreadable");
      if (conflicts.length && !opts.allowConflicts) throw new GameInstallError("E_MOD_CONFLICT", `other mods override the same assets: ${conflicts.map((c) => `${c.pak} (${c.detail})`).join("; ")}`, { conflicts });

      const v = this.opts.validate ? this.opts.validate(pakPath, profile) : validatePak(pakPath, new GameAssets(this.layout.pakDir), getProfile(profile.gestureProfile));
      if (!v.ok) throw new GameInstallError("E_PAK_INVALID", `the pak failed validation: ${v.errors.slice(0, 5).join("; ")}`, { errors: v.errors });

      const newSha = await sha256OfFile(pakPath);
      this.backupSaves();
      const backup = this.storeBackup(pakPath, newSha);
      const receipt: GameReceipt = { pakSha256: newSha, pakSize: statSync(pakPath).size, installedAt: new Date().toISOString(), steamBuildId: fp.steamBuildId, exeSha256: fp.exeSha256, songs, backup };

      mkdirSync(this.modsDir, { recursive: true });
      const txId = randomBytes(6).toString("hex");
      copyFileSync(pakPath, this.tmp);
      if ((await sha256OfFile(this.tmp)) !== newSha) {
        rmSync(this.tmp, { force: true });
        throw new GameInstallError("E_PAK_INVALID", "copy into the game folder is corrupt");
      }
      writeFileSync(this.journalPath, JSON.stringify({ txId, state: "copied", newSha, receipt } satisfies Journal));
      this.opts.onStep?.("copied");
      writeFileSync(this.journalPath, JSON.stringify({ txId, state: "swapping", newSha, receipt } satisfies Journal));
      this.opts.onStep?.("journal-swapping");
      renameSync(this.tmp, this.target); // atomic replace on the same volume
      this.opts.onStep?.("swapped");
      writeFileSync(this.receiptPath, JSON.stringify(receipt, null, 2));
      rmSync(this.journalPath, { force: true });
      this.log.info("installed custom songs pak", { sha256: newSha, songs: songs.map((s) => s.id), build: fp.steamBuildId, previous: mod.sha256 ?? null });
      return receipt;
    });
  }

  /** Removes only our pak (verified by SHA-256). Backups stay in the app's data folder. */
  async uninstall(): Promise<void> {
    await this.locked(async () => {
      await this.recoverUnlocked();
      this.assertNotRunning();
      const mod = await this.modState();
      if (mod.state === "NOT_INSTALLED") throw new GameInstallError("E_NOT_INSTALLED", "the custom songs mod is not installed");
      if (mod.state === "FOREIGN") throw new GameInstallError("E_FOREIGN_PAK", `${this.target} was not installed by this app — not removed`);
      if (mod.state === "MODIFIED") throw new GameInstallError("E_MODIFIED_PAK", `${this.target} was changed outside this app — not removed`);
      if (existsSync(this.target)) rmSync(this.target);
      rmSync(this.receiptPath, { force: true });
      this.log.info("removed custom songs pak", { sha256: mod.sha256 ?? null });
    });
  }

  /** Restores a backup (default: the newest one that is not the installed version). */
  async restore(backupFile?: string): Promise<GameReceipt> {
    const receipt = this.readReceipt();
    const pick = backupFile ? this.listBackups().find((b) => b.file === backupFile) : this.listBackups(receipt?.pakSha256).find((b) => !b.current);
    if (!pick) throw new GameInstallError("E_NO_BACKUP", "no earlier version to restore");
    if ((await sha256OfFile(pick.file)) !== pick.sha256) throw new GameInstallError("E_NO_BACKUP", `backup ${basename(pick.file)} is damaged`);
    const r = await this.install(pick.file, receipt?.songs ?? []);
    this.log.info("restored backup", { file: basename(pick.file), sha256: pick.sha256 });
    return r;
  }

  /**
   * Repair: finish/roll back interrupted swaps, remove leftovers, and reinstall our pak from its backup
   * when it is missing. Never touches a foreign or modified file.
   */
  async repair(): Promise<{ recovered: string; action: string }> {
    const recovered = await this.recover();
    const mod = await this.modState();
    if (mod.state === "MISSING" && mod.receipt) {
      const b = this.listBackups(mod.receipt.pakSha256).find((x) => x.current);
      if (!b) throw new GameInstallError("E_NO_BACKUP", "the installed pak is missing and no backup of it exists — rebuild and install again");
      await this.install(b.file, mod.receipt.songs);
      return { recovered, action: "reinstalled the missing pak from backup" };
    }
    if (mod.state === "FOREIGN" || mod.state === "MODIFIED") return { recovered, action: `left ${mod.state.toLowerCase()} file untouched — remove it manually if it is not needed` };
    return { recovered, action: mod.state === "INSTALLED_STALE" ? "game was updated: rebuild against the new build, or remove the mod" : "nothing to repair" };
  }
}

/**
 * Recursive folder copy built on mkdirSync/readdirSync/copyFileSync. Not fs.cpSync: its native Windows
 * implementation in some Node versions mishandles non-ASCII paths (the CI runner's Node 22 left the backup
 * folder empty for a path containing "ą"), and save backups must work for any user profile name.
 * Returns the number of files copied.
 */
export function copyDirSync(from: string, to: string): number {
  mkdirSync(to, { recursive: true });
  let files = 0;
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, e.name), dst = join(to, e.name);
    if (e.isDirectory()) files += copyDirSync(src, dst);
    else if (e.isFile()) { copyFileSync(src, dst); files++; }
  }
  return files;
}
