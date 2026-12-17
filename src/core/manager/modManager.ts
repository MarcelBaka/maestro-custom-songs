import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { CustomSongsError } from "../errors";
import { sha256Hex } from "../hash";
import type { SongIndex, SongManifest } from "../types";
import { validateIndex, validatePackageFiles } from "../validate";
import { safeUnzip, unsafeEntryReason } from "../zip";
import { compareSemver } from "./semver";

export const SONG_ID_RE = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const RECEIPT = ".install.json";
const INDEX_TTL_MS = 60 * 60 * 1000;
const MAX_DOWNLOAD = 512 * 1024 * 1024;

export type TxState = "prepared" | "swapping";
export type TxStep = "staged" | "journal-swapping" | "backup-moved" | "new-moved";

export interface InstallReceipt {
  txId: string;
  id: string;
  version: string;
  source: { kind: "index"; url: string; variant: "full" | "noaudio" } | { kind: "zip"; file: string } | { kind: "audio-fill"; file: string };
  packageSha256: string;
  hasAudio: boolean;
  installedAt: string;
}

export interface InstalledSong {
  id: string;
  version: string;
  title: string;
  artist: string;
  hasAudio: boolean;
  receipt?: InstallReceipt;
  valid: boolean;
  problems: string[];
}

export interface IndexResult {
  index: SongIndex;
  source: "network" | "cache" | "cache-revalidated" | "cache-offline";
  fetchedAt: number;
}

export interface RecoveryReport {
  rolledBack: string[];
  committed: string[];
  cleaned: string[];
}

export interface ManagerOptions {
  /** The CustomSongs/ folder the game (or the Unity runtime) reads. */
  songsRoot: string;
  /** Where index.json is cached. */
  cacheDir: string;
  indexUrl: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** Test hook: called after each transaction step; throwing simulates a crash at that point. */
  onStep?: (step: TxStep, txId: string) => void;
}

function isLoopback(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

export function assertAllowedUrl(url: string): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new CustomSongsError("E_INSECURE_URL", `invalid URL: ${url}`);
  }
  if (u.protocol === "https:") return u;
  if (u.protocol === "http:" && isLoopback(u.hostname)) return u;
  throw new CustomSongsError("E_INSECURE_URL", `only https:// (or http:// on loopback for tests) is allowed: ${url}`);
}

export { searchIndex, searchKey } from "./search";

export class ModManager {
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;

  constructor(private readonly opts: ManagerOptions) {
    this.fetchFn = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  get songsRoot(): string {
    return this.opts.songsRoot;
  }

  private dir(...parts: string[]): string {
    return join(this.opts.songsRoot, ...parts);
  }

  private songDir(id: string): string {
    if (!SONG_ID_RE.test(id) || id.includes("..")) throw new CustomSongsError("E_UNSAFE_PATH", `invalid song id: ${id}`);
    const p = resolve(this.opts.songsRoot, id);
    const rel = relative(resolve(this.opts.songsRoot), p);
    if (rel.startsWith("..") || isAbsolute(rel) || rel.includes("\\") || rel.includes("/")) {
      throw new CustomSongsError("E_UNSAFE_PATH", `song folder escapes CustomSongs: ${id}`);
    }
    return p;
  }

  private step(step: TxStep, txId: string) {
    this.opts.onStep?.(step, txId);
  }

  // ------------------------------------------------------------------ recovery (§5.2)

  async recover(): Promise<RecoveryReport> {
    const report: RecoveryReport = { rolledBack: [], committed: [], cleaned: [] };
    const txDir = this.dir(".tx");
    if (existsSync(txDir)) {
      for (const f of (await readdir(txDir)).filter((f) => f.endsWith(".json")).sort()) {
        const journalPath = join(txDir, f);
        let j: { txId: string; id: string; state: TxState };
        try {
          j = JSON.parse(await readFile(journalPath, "utf8"));
        } catch {
          await rm(journalPath, { force: true });
          continue;
        }
        const staging = this.dir(".staging", j.txId);
        const backup = this.dir(".backup", j.txId);
        const target = this.songDir(j.id);
        if (j.state === "prepared") {
          await rm(staging, { recursive: true, force: true });
          report.cleaned.push(j.txId);
        } else {
          const receipt = await this.readReceipt(target);
          const targetOk = receipt?.txId === j.txId && (await this.validateInstalledDir(target)).valid;
          if (targetOk) {
            await rm(backup, { recursive: true, force: true });
            report.committed.push(j.id);
          } else {
            if (existsSync(backup)) {
              await rm(target, { recursive: true, force: true });
              await rename(backup, target);
            } else if (existsSync(staging) && !existsSync(target)) {
              // fresh install interrupted before the new folder moved: nothing to restore
            }
            await rm(staging, { recursive: true, force: true });
            report.rolledBack.push(j.id);
          }
        }
        await rm(journalPath, { force: true });
      }
    }
    for (const leftover of [".staging", ".trash"]) {
      const d = this.dir(leftover);
      if (existsSync(d)) {
        for (const e of await readdir(d)) {
          await rm(join(d, e), { recursive: true, force: true });
          report.cleaned.push(`${leftover}/${e}`);
        }
      }
    }
    // backups without a journal can only come from a crash after commit cleanup started
    const b = this.dir(".backup");
    if (existsSync(b)) for (const e of await readdir(b)) await rm(join(b, e), { recursive: true, force: true });
    return report;
  }

  // ------------------------------------------------------------------ index

  async getIndex(opts: { forceRefresh?: boolean } = {}): Promise<IndexResult> {
    await mkdir(this.opts.cacheDir, { recursive: true });
    const cachePath = join(this.opts.cacheDir, "index.json");
    const metaPath = join(this.opts.cacheDir, "index.meta.json");
    let cached: SongIndex | undefined;
    let meta: { url: string; etag?: string; fetchedAt: number } | undefined;
    try {
      meta = JSON.parse(await readFile(metaPath, "utf8"));
      const c = JSON.parse(await readFile(cachePath, "utf8"));
      if (meta?.url === this.opts.indexUrl && validateIndex(c).ok) cached = c;
    } catch {
      cached = undefined;
    }
    if (cached && meta && !opts.forceRefresh && this.now() - meta.fetchedAt < INDEX_TTL_MS) {
      return { index: cached, source: "cache", fetchedAt: meta.fetchedAt };
    }
    assertAllowedUrl(this.opts.indexUrl);
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (cached && meta?.etag) headers["if-none-match"] = meta.etag;
      const res = await this.fetchFn(this.opts.indexUrl, { headers });
      if (res.status === 304 && cached) {
        const fetchedAt = this.now();
        await writeFile(metaPath, JSON.stringify({ ...meta, fetchedAt }));
        return { index: cached, source: "cache-revalidated", fetchedAt };
      }
      if (!res.ok) throw new CustomSongsError("E_NETWORK", `index HTTP ${res.status}`);
      const body = await res.json();
      const v = validateIndex(body);
      if (!v.ok) throw new CustomSongsError("E_VALIDATION", "index.json failed validation", v.issues);
      const fetchedAt = this.now();
      await writeFile(cachePath, JSON.stringify(body, null, 2));
      await writeFile(metaPath, JSON.stringify({ url: this.opts.indexUrl, etag: res.headers.get("etag") ?? undefined, fetchedAt }));
      return { index: body as SongIndex, source: "network", fetchedAt };
    } catch (e) {
      if (cached && meta && !(e instanceof CustomSongsError && e.code === "E_VALIDATION")) {
        return { index: cached, source: "cache-offline", fetchedAt: meta.fetchedAt };
      }
      if (e instanceof CustomSongsError) throw e;
      throw new CustomSongsError("E_NETWORK", `cannot fetch index: ${(e as Error).message}`);
    }
  }

  // ------------------------------------------------------------------ queries

  private async readReceipt(dir: string): Promise<InstallReceipt | undefined> {
    try {
      return JSON.parse(await readFile(join(dir, RECEIPT), "utf8"));
    } catch {
      return undefined;
    }
  }

  private async readDirFiles(dir: string): Promise<Map<string, Uint8Array>> {
    const files = new Map<string, Uint8Array>();
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (!e.isFile() || e.name.startsWith(".") || unsafeEntryReason(e.name)) continue;
      files.set(e.name, new Uint8Array(await readFile(join(dir, e.name))));
    }
    return files;
  }

  private async validateInstalledDir(dir: string): Promise<{ valid: boolean; manifest?: SongManifest; hasAudio: boolean; problems: string[] }> {
    if (!existsSync(dir)) return { valid: false, hasAudio: false, problems: ["missing folder"] };
    const v = validatePackageFiles(await this.readDirFiles(dir), sha256Hex);
    return {
      valid: v.ok,
      manifest: v.parsed?.manifest,
      hasAudio: v.parsed?.hasAudio ?? false,
      problems: v.issues.map((i) => `${i.code} ${i.path}: ${i.message}`),
    };
  }

  async listInstalled(): Promise<InstalledSong[]> {
    if (!existsSync(this.opts.songsRoot)) return [];
    const out: InstalledSong[] = [];
    for (const e of (await readdir(this.opts.songsRoot, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const dir = join(this.opts.songsRoot, e.name);
      const v = await this.validateInstalledDir(dir);
      const receipt = await this.readReceipt(dir);
      out.push({
        id: e.name,
        version: v.manifest?.version ?? receipt?.version ?? "?",
        title: v.manifest?.title ?? e.name,
        artist: v.manifest?.artist ?? "",
        hasAudio: v.hasAudio,
        receipt,
        valid: v.valid,
        problems: v.problems,
      });
    }
    return out;
  }

  async checkUpdates(index: SongIndex): Promise<Array<{ id: string; installed: string; available: string }>> {
    const installed = await this.listInstalled();
    const res: Array<{ id: string; installed: string; available: string }> = [];
    for (const s of installed) {
      const entry = index.songs.find((x) => x.id === s.id);
      if (entry && s.version !== "?" && compareSemver(entry.version, s.version) > 0) res.push({ id: s.id, installed: s.version, available: entry.version });
    }
    return res;
  }

  // ------------------------------------------------------------------ install / update

  private async download(url: string, expectedSize: number): Promise<Uint8Array> {
    assertAllowedUrl(url);
    if (expectedSize > MAX_DOWNLOAD) throw new CustomSongsError("E_TOO_LARGE", "package too large");
    let res: Response;
    try {
      res = await this.fetchFn(url, { redirect: "follow" });
    } catch (e) {
      throw new CustomSongsError("E_NETWORK", `download failed: ${(e as Error).message}`);
    }
    if (res.url) assertAllowedUrl(res.url); // redirect target must also be allowed
    if (!res.ok) throw new CustomSongsError("E_NETWORK", `download HTTP ${res.status}`);
    const len = Number(res.headers.get("content-length") ?? "0");
    if (len && len !== expectedSize) throw new CustomSongsError("E_HASH_MISMATCH", `size ${len} differs from index (${expectedSize})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length !== expectedSize) throw new CustomSongsError("E_HASH_MISMATCH", `size ${bytes.length} differs from index (${expectedSize})`);
    return bytes;
  }

  async installFromIndex(index: SongIndex, id: string, variant: "full" | "noaudio" = "full"): Promise<InstallReceipt> {
    const entry = index.songs.find((s) => s.id === id);
    if (!entry) throw new CustomSongsError("E_NOT_INSTALLED", `song ${id} not in index`);
    const pkg = entry.packages.find((p) => p.variant === variant) ?? entry.packages[0]!;
    const bytes = await this.download(pkg.url, pkg.sizeBytes);
    // SHA-256 of the archive is verified BEFORE anything is decompressed.
    const sha = sha256Hex(bytes);
    if (sha !== pkg.sha256) throw new CustomSongsError("E_HASH_MISMATCH", `SHA-256 mismatch for ${pkg.url}: got ${sha}, index says ${pkg.sha256}`);
    return this.installPackageBytes(bytes, { kind: "index", url: pkg.url, variant: pkg.variant }, { expectId: id, expectVersion: entry.version, expectAudioSha: entry.audioSha256 });
  }

  async installFromZipFile(path: string): Promise<InstallReceipt> {
    const st = await stat(path);
    if (st.size > MAX_DOWNLOAD) throw new CustomSongsError("E_TOO_LARGE", "package too large");
    const bytes = new Uint8Array(await readFile(path));
    return this.installPackageBytes(bytes, { kind: "zip", file: path });
  }

  async update(index: SongIndex, id: string): Promise<InstallReceipt | undefined> {
    const installed = (await this.listInstalled()).find((s) => s.id === id);
    if (!installed) throw new CustomSongsError("E_NOT_INSTALLED", `${id} is not installed`);
    const entry = index.songs.find((s) => s.id === id);
    if (!entry || compareSemver(entry.version, installed.version) <= 0) return undefined;
    // keep the user's audio if they installed the no-audio variant and filled it in: prefer full package when available
    const variant = entry.packages.some((p) => p.variant === "full") ? "full" : "noaudio";
    const receipt = await this.installFromIndex(index, id, variant);
    return receipt;
  }

  private async installPackageBytes(
    bytes: Uint8Array,
    source: InstallReceipt["source"],
    expect: { expectId?: string; expectVersion?: string; expectAudioSha?: string } = {},
  ): Promise<InstallReceipt> {
    await this.recover();
    const files = safeUnzip(bytes); // §5.1 checks happen before decompression
    const v = validatePackageFiles(files, sha256Hex);
    if (!v.ok || !v.parsed) throw new CustomSongsError("E_VALIDATION", "package failed validation", v.issues);
    const m = v.parsed.manifest;
    if (expect.expectId && m.id !== expect.expectId) throw new CustomSongsError("E_VALIDATION", `package id ${m.id} does not match index ${expect.expectId}`);
    if (expect.expectVersion && m.version !== expect.expectVersion) throw new CustomSongsError("E_VALIDATION", `package version ${m.version} does not match index ${expect.expectVersion}`);
    if (expect.expectAudioSha && m.audio.sha256 !== expect.expectAudioSha) throw new CustomSongsError("E_VALIDATION", "audio hash differs from index");

    const txId = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
    const staging = this.dir(".staging", txId);
    await mkdir(staging, { recursive: true });
    for (const [name, data] of files) {
      const target = resolve(staging, name);
      if (relative(staging, target) !== name) throw new CustomSongsError("E_UNSAFE_PATH", `entry escapes staging: ${name}`);
      await writeFile(target, data, { flag: "wx" });
    }

    // Audio of a no-audio package can be carried over from the installed version when hashes match.
    let hasAudio = v.parsed.hasAudio;
    if (!hasAudio) {
      const current = this.songDir(m.id);
      const old = join(current, m.audio.file);
      if (existsSync(old)) {
        const oldBytes = new Uint8Array(await readFile(old));
        if (sha256Hex(oldBytes) === m.audio.sha256) {
          await writeFile(join(staging, m.audio.file), oldBytes);
          hasAudio = true;
        }
      }
    }

    const receipt: InstallReceipt = {
      txId,
      id: m.id,
      version: m.version,
      source,
      packageSha256: sha256Hex(bytes),
      hasAudio,
      installedAt: new Date(this.now()).toISOString(),
    };
    await writeFile(join(staging, RECEIPT), JSON.stringify(receipt, null, 2));
    await this.commit(m.id, txId);
    return receipt;
  }

  /** Swaps .staging/<tx> into <id> using the journal protocol of SPEC §5.2. */
  private async commit(id: string, txId: string): Promise<void> {
    const target = this.songDir(id);
    const staging = this.dir(".staging", txId);
    const backup = this.dir(".backup", txId);
    const txDir = this.dir(".tx");
    await mkdir(txDir, { recursive: true });
    await mkdir(this.dir(".backup"), { recursive: true });
    const journal = join(txDir, `${txId}.json`);
    await writeFile(journal, JSON.stringify({ txId, id, state: "prepared" }));
    this.step("staged", txId);
    await writeFile(journal, JSON.stringify({ txId, id, state: "swapping" }));
    this.step("journal-swapping", txId);
    if (existsSync(target)) await rename(target, backup);
    this.step("backup-moved", txId);
    await rename(staging, target);
    this.step("new-moved", txId);
    await rm(backup, { recursive: true, force: true });
    await rm(journal, { force: true });
  }

  // ------------------------------------------------------------------ fill audio / remove

  async fillAudio(id: string, audioPath: string): Promise<InstallReceipt> {
    await this.recover();
    const dir = this.songDir(id);
    const v = await this.validateInstalledDir(dir);
    if (!v.valid || !v.manifest) throw new CustomSongsError("E_NOT_INSTALLED", `${id} is not installed or invalid`);
    const audio = new Uint8Array(await readFile(audioPath));
    const sha = sha256Hex(audio);
    if (sha !== v.manifest.audio.sha256) {
      throw new CustomSongsError("E_AUDIO_HASH", `this audio file does not match the song (SHA-256 ${sha.slice(0, 12)}…, expected ${v.manifest.audio.sha256.slice(0, 12)}…)`);
    }
    const txId = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
    const staging = this.dir(".staging", txId);
    await mkdir(staging, { recursive: true });
    for (const [name, data] of await this.readDirFiles(dir)) await writeFile(join(staging, name), data);
    await writeFile(join(staging, v.manifest.audio.file), audio);
    const old = await this.readReceipt(dir);
    const receipt: InstallReceipt = {
      txId,
      id,
      version: v.manifest.version,
      source: { kind: "audio-fill", file: audioPath },
      packageSha256: old?.packageSha256 ?? "",
      hasAudio: true,
      installedAt: new Date(this.now()).toISOString(),
    };
    await writeFile(join(staging, RECEIPT), JSON.stringify(receipt, null, 2));
    await this.commit(id, txId);
    return receipt;
  }

  async remove(id: string): Promise<void> {
    await this.recover();
    const dir = this.songDir(id);
    if (!existsSync(dir)) throw new CustomSongsError("E_NOT_INSTALLED", `${id} is not installed`);
    const trash = this.dir(".trash");
    await mkdir(trash, { recursive: true });
    const t = join(trash, `${id}-${randomBytes(4).toString("hex")}`);
    await rename(dir, t); // atomic disappearance for the game
    await rm(t, { recursive: true, force: true });
  }
}
