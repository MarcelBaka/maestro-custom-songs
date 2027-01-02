import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { CustomSongsError } from "../errors";
import { sha256Hex } from "../hash";
import type { SongIndex, SongManifest } from "../types";
import { validateIndex, validatePackageFiles } from "../validate";
import { safeUnzip, unsafeEntryReason } from "../zip";
import { withSongsLock } from "./lock";
import { fetchCapped, MAX_INDEX_BYTES, type NetOptions } from "./net";
import { acceptOtherAudio, audioExtension, withExactAudio, withOwnAudio, type OtherAudio, type OwnAudio } from "./other-audio";
import { planUpdate, updateVariant, type Ownership } from "./plan";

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
  /**
   * Present when the song uses a different file than the one its map was made with (SPEC §5.5): the `audio` part of
   * the package's own song.json. The installed song.json describes the user's file instead.
   */
  packageAudio?: SongManifest["audio"];
}

export interface InstalledSong {
  id: string;
  version: string;
  title: string;
  artist: string;
  mapper: string;
  /** Names and levels from song.json, easiest first. */
  difficulties: Array<{ name: string; level: number }>;
  hasAudio: boolean;
  receipt?: InstallReceipt;
  valid: boolean;
  problems: string[];
  /** SHA-256 the manifest requires for the audio file. */
  audioSha256?: string;
  /** "manual"/"uncertain" folders are shown but never modified (SPEC §5.3). */
  ownership: Ownership;
  ownershipReason?: string;
}

export interface InstallOptions {
  /** Audio file picked by the user when the new release ships without audio (SPEC §5.4). */
  audioPath?: string;
  /** Lets `audioPath` be a different file of the same song (SPEC §5.5). */
  other?: OtherAudio;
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
  /** Cancellation, timeout and progress for network requests. */
  net?: NetOptions;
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

  /** Rolls back or finishes interrupted transactions. Takes the CustomSongs lock. */
  async recover(): Promise<RecoveryReport> {
    return this.locked(() => this.recoverUnlocked());
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    return withSongsLock(this.opts.songsRoot, fn);
  }

  /** Must only run while holding the lock: it deletes staging folders, which belong to the lock holder. */
  private async recoverUnlocked(): Promise<RecoveryReport> {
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
        // A damaged journal (null, wrong shape, unsafe id) must not abort recovery of the others.
        const okJournal =
          !!j && typeof j === "object" && typeof j.txId === "string" && /^[a-z0-9-]{1,64}$/.test(j.txId) &&
          typeof j.id === "string" && SONG_ID_RE.test(j.id) && !j.id.includes("..") && (j.state === "prepared" || j.state === "swapping");
        if (!okJournal) {
          await rm(journalPath, { force: true });
          report.cleaned.push(`.tx/${f}`);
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
      const { res, bytes } = await fetchCapped(this.fetchFn, this.opts.indexUrl, { headers }, { maxBytes: MAX_INDEX_BYTES, tooLargeCode: "E_TOO_LARGE", label: "index.json" }, this.opts.net);
      if (res.status === 304 && cached) {
        const fetchedAt = this.now();
        await writeFile(metaPath, JSON.stringify({ ...meta, fetchedAt }));
        return { index: cached, source: "cache-revalidated", fetchedAt };
      }
      if (!res.ok) throw new CustomSongsError("E_NETWORK", `index HTTP ${res.status}`);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        throw new CustomSongsError("E_VALIDATION", "index.json is not valid JSON");
      }
      const v = validateIndex(body);
      if (!v.ok) throw new CustomSongsError("E_VALIDATION", "index.json failed validation", v.issues);
      const fetchedAt = this.now();
      await writeFile(cachePath, JSON.stringify(body, null, 2));
      await writeFile(metaPath, JSON.stringify({ url: this.opts.indexUrl, etag: res.headers.get("etag") ?? undefined, fetchedAt }));
      return { index: body as SongIndex, source: "network", fetchedAt };
    } catch (e) {
      if (cached && meta && !(e instanceof CustomSongsError && (e.code === "E_VALIDATION" || e.code === "E_CANCELLED"))) {
        return { index: cached, source: "cache-offline", fetchedAt: meta.fetchedAt };
      }
      if (e instanceof CustomSongsError) throw e;
      throw new CustomSongsError("E_NETWORK", `cannot fetch index: ${(e as Error).message}`);
    }
  }

  // ------------------------------------------------------------------ queries

  private async readReceipt(dir: string): Promise<InstallReceipt | undefined> {
    try {
      const r = JSON.parse(await readFile(join(dir, RECEIPT), "utf8"));
      return isReceipt(r) ? r : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Decides whether a folder in CustomSongs/ belongs to this app (SPEC §5.3): it must hold a well-formed
   * .install.json whose id equals the folder name and the id in song.json (and whose version equals the manifest's).
   * Read-only.
   */
  async ownership(id: string): Promise<{ kind: "absent" } | { kind: Ownership; reason?: string; receipt?: InstallReceipt }> {
    const dir = this.songDir(id);
    let st;
    try {
      st = await lstat(dir);
    } catch {
      return { kind: "absent" };
    }
    if (st.isSymbolicLink() || !st.isDirectory()) return { kind: "uncertain", reason: "not a regular folder" };
    let raw: string;
    try {
      raw = await readFile(join(dir, RECEIPT), "utf8");
    } catch {
      return { kind: "manual", reason: "no .install.json — added outside this app" };
    }
    let receipt: unknown;
    try {
      receipt = JSON.parse(raw);
    } catch {
      return { kind: "uncertain", reason: ".install.json is not valid JSON" };
    }
    if (!isReceipt(receipt)) return { kind: "uncertain", reason: ".install.json is malformed" };
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(join(dir, "song.json"), "utf8"));
    } catch {
      return { kind: "uncertain", reason: "song.json missing or unreadable" };
    }
    // Valid JSON is not enough: null, arrays and scalars would throw on property access below.
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { kind: "uncertain", reason: "song.json is not a JSON object" };
    }
    const manifest = parsed as { id?: unknown; version?: unknown };
    if (receipt.id !== id || manifest.id !== id) {
      return { kind: "uncertain", reason: `ids differ: folder ${id}, receipt ${receipt.id}, song.json ${String(manifest.id)}` };
    }
    if (receipt.version !== manifest.version) {
      return { kind: "uncertain", reason: `version in song.json (${String(manifest.version)}) differs from receipt (${receipt.version}) — files changed outside this app` };
    }
    return { kind: "managed", receipt };
  }

  /** Throws E_INSTALL_CONFLICT unless the folder is absent (when allowed) or managed by this app. */
  private async assertManaged(id: string, allowAbsent: boolean): Promise<"absent" | "managed"> {
    const o = await this.ownership(id);
    if (o.kind === "absent") {
      if (allowAbsent) return "absent";
      throw new CustomSongsError("E_NOT_INSTALLED", `${id} is not installed`);
    }
    if (o.kind !== "managed") {
      throw new CustomSongsError("E_INSTALL_CONFLICT", `${id} was not installed by this app and will not be modified (${o.reason})`, [], { id, ownership: o.kind, reason: o.reason });
    }
    return "managed";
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
    // Read-only: never repairs or deletes anything.
    if (!existsSync(dir)) return { valid: false, hasAudio: false, problems: ["missing folder"] };
    const v = validatePackageFiles(await this.readDirFiles(dir), sha256Hex);
    return {
      valid: v.ok,
      manifest: v.parsed?.manifest,
      hasAudio: v.parsed?.hasAudio ?? false,
      problems: v.issues.map((i) => `${i.code} ${i.path}: ${i.message}`),
    };
  }

  /** Read-only listing: no recovery, no writes, so it cannot disturb a running install. */
  async listInstalled(): Promise<InstalledSong[]> {
    if (!existsSync(this.opts.songsRoot)) return [];
    const out: InstalledSong[] = [];
    for (const e of (await readdir(this.opts.songsRoot, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!e.isDirectory() || e.name.startsWith(".")) continue;
      const dir = join(this.opts.songsRoot, e.name);
      const v = await this.validateInstalledDir(dir);
      const receipt = await this.readReceipt(dir);
      const own = SONG_ID_RE.test(e.name) ? await this.ownership(e.name) : { kind: "uncertain" as const, reason: "folder name is not a valid song id" };
      out.push({
        ownership: own.kind === "absent" ? "uncertain" : own.kind,
        ownershipReason: "reason" in own ? own.reason : undefined,
        audioSha256: v.manifest?.audio.sha256,
        id: e.name,
        version: v.manifest?.version ?? receipt?.version ?? "?",
        title: v.manifest?.title ?? e.name,
        artist: v.manifest?.artist ?? "",
        mapper: v.manifest?.mapper ?? "",
        difficulties: (v.manifest?.difficulties ?? []).map((d) => ({ name: d.name, level: d.level })).sort((a, b) => a.level - b.level),
        hasAudio: v.hasAudio,
        receipt,
        valid: v.valid,
        problems: v.problems,
      });
    }
    return out;
  }

  async checkUpdates(index: SongIndex): Promise<Array<{ id: string; installed: string; available: string; audioRequired: boolean }>> {
    const res: Array<{ id: string; installed: string; available: string; audioRequired: boolean }> = [];
    for (const s of await this.listInstalled()) {
      const plan = planUpdate(index.songs.find((x) => x.id === s.id), s);
      if (plan) res.push({ id: s.id, installed: s.version, available: plan.version, audioRequired: plan.audioRequired });
    }
    return res;
  }

  // ------------------------------------------------------------------ install / update

  private async download(url: string, expectedSize: number): Promise<Uint8Array> {
    assertAllowedUrl(url);
    if (expectedSize > MAX_DOWNLOAD) throw new CustomSongsError("E_TOO_LARGE", "package too large");
    // never hold more than the index declares: a lying or endless server is cut off at expectedSize
    const { res, bytes } = await fetchCapped(this.fetchFn, url, { redirect: "follow" }, { maxBytes: expectedSize, tooLargeCode: "E_HASH_MISMATCH", label: "package" }, this.opts.net);
    if (res.url) assertAllowedUrl(res.url); // redirect target must also be allowed
    if (!res.ok) throw new CustomSongsError("E_NETWORK", `download HTTP ${res.status}`);
    if (bytes.length !== expectedSize) throw new CustomSongsError("E_HASH_MISMATCH", `size ${bytes.length} differs from index (${expectedSize})`);
    return bytes;
  }

  async installFromIndex(index: SongIndex, id: string, variant: "full" | "noaudio" = "full", opts: InstallOptions = {}): Promise<InstallReceipt> {
    const entry = index.songs.find((s) => s.id === id);
    if (!entry) throw new CustomSongsError("E_NOT_INSTALLED", `song ${id} not in index`);
    await this.assertManaged(id, true); // fail fast, before downloading; re-checked under the lock
    const pkg = entry.packages.find((p) => p.variant === variant) ?? entry.packages[0]!;
    const bytes = await this.download(pkg.url, pkg.sizeBytes);
    // SHA-256 of the archive is verified BEFORE anything is decompressed.
    const sha = sha256Hex(bytes);
    if (sha !== pkg.sha256) throw new CustomSongsError("E_HASH_MISMATCH", `SHA-256 mismatch for ${pkg.url}: got ${sha}, index says ${pkg.sha256}`);
    return this.installPackageBytes(bytes, { kind: "index", url: pkg.url, variant: pkg.variant }, { expectId: id, expectVersion: entry.version, expectAudioSha: entry.audioSha256 }, opts);
  }

  async installFromZipFile(path: string, opts: InstallOptions = {}): Promise<InstallReceipt> {
    const st = await stat(path);
    if (st.size > MAX_DOWNLOAD) throw new CustomSongsError("E_TOO_LARGE", "package too large");
    const bytes = new Uint8Array(await readFile(path));
    return this.installPackageBytes(bytes, { kind: "zip", file: path }, {}, opts);
  }

  /**
   * Updates a managed song to the index version. When the new release ships without audio and the installed
   * audio does not match it, rejects with E_AUDIO_REQUIRED (nothing changes) unless `opts.audioPath` is given.
   */
  async update(index: SongIndex, id: string, opts: InstallOptions = {}): Promise<InstallReceipt | undefined> {
    await this.assertManaged(id, false);
    const installed = (await this.listInstalled()).find((s) => s.id === id);
    const entry = index.songs.find((s) => s.id === id);
    if (!installed || !planUpdate(entry, installed)) return undefined;
    return this.installFromIndex(index, id, updateVariant(entry!), opts);
  }

  private async installPackageBytes(
    bytes: Uint8Array,
    source: InstallReceipt["source"],
    expect: { expectId?: string; expectVersion?: string; expectAudioSha?: string },
    opts: InstallOptions,
  ): Promise<InstallReceipt> {
    const files = safeUnzip(bytes); // §5.1 checks happen before decompression
    const v = validatePackageFiles(files, sha256Hex);
    if (!v.ok || !v.parsed) throw new CustomSongsError("E_VALIDATION", "package failed validation", v.issues);
    const m = v.parsed.manifest;
    if (expect.expectId && m.id !== expect.expectId) throw new CustomSongsError("E_VALIDATION", `package id ${m.id} does not match index ${expect.expectId}`);
    if (expect.expectVersion && m.version !== expect.expectVersion) throw new CustomSongsError("E_VALIDATION", `package version ${m.version} does not match index ${expect.expectVersion}`);
    if (expect.expectAudioSha && m.audio.sha256 !== expect.expectAudioSha) throw new CustomSongsError("E_VALIDATION", "audio hash differs from index");

    let picked: Uint8Array | undefined;
    let own: OwnAudio | undefined; // the picked file, when it is not the mapper's own (SPEC §5.5)
    if (opts.audioPath && !v.parsed.hasAudio) {
      picked = new Uint8Array(await readFile(opts.audioPath));
      const got = sha256Hex(picked);
      if (got !== m.audio.sha256) {
        // asked before the lock: a dialog must never hold it
        if (opts.other) own = await acceptOtherAudio(files, m, picked, audioExtension(opts.audioPath), opts.other);
        else throw new CustomSongsError("E_AUDIO_HASH", `the chosen audio does not match version ${m.version} (SHA-256 ${got.slice(0, 12)}…, expected ${m.audio.sha256.slice(0, 12)}…)`, [], { expectedSha256: m.audio.sha256 });
      }
    }

    // Ownership check, staging and commit run under one lock (SPEC §5.3).
    return this.locked(async () => {
      await this.recoverUnlocked();
      const state = await this.assertManaged(m.id, true);
      const target = this.songDir(m.id);

      // Audio for a package that ships without it (SPEC §5.4).
      let content = files;
      if (!v.parsed!.hasAudio && picked) content = own ? withOwnAudio(files, m, own) : withExactAudio(files, m, picked);
      let hasAudio = v.parsed!.hasAudio || !!picked;
      let previousPlayable = false;
      if (!hasAudio && state === "managed") {
        const old = await this.validateInstalledDir(target);
        previousPlayable = old.valid && old.hasAudio;
        if (old.manifest && old.hasAudio) {
          const oldFile = join(target, old.manifest.audio.file); // path from the OLD manifest
          const oldBytes = new Uint8Array(await readFile(oldFile));
          if (sha256Hex(oldBytes) === m.audio.sha256) {
            content = withExactAudio(files, m, oldBytes); // carried over, renamed if needed
            hasAudio = true;
          } else if ((await this.readReceipt(target))?.packageAudio?.sha256 === m.audio.sha256) {
            // The map still goes with the recording the user replaced with their own file: keep that file (§5.5).
            own = { bytes: oldBytes, durationMs: old.manifest.audio.durationMs, ext: audioExtension(oldFile) };
            try {
              content = withOwnAudio(files, m, own);
              hasAudio = true;
            } catch (e) {
              if (!(e instanceof CustomSongsError && e.code === "E_NOTE_PAST_END")) throw e;
              own = undefined; // the new map is longer than the user's file: they have to pick another one
            }
          }
        }
        if (!hasAudio && previousPlayable) {
          throw new CustomSongsError(
            "E_AUDIO_REQUIRED",
            `version ${m.version} of ${m.id} ships without audio and needs a different audio file; pick it to update (the installed version is unchanged)`,
            [],
            { id: m.id, version: m.version, expectedSha256: m.audio.sha256, file: m.audio.file },
          );
        }
      }

      const txId = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
      const staging = this.dir(".staging", txId);
      let committing = false;
      try {
        await mkdir(staging, { recursive: true });
        for (const [name, data] of content) {
          const dest = resolve(staging, name);
          if (relative(staging, dest) !== name) throw new CustomSongsError("E_UNSAFE_PATH", `entry escapes staging: ${name}`);
          await writeFile(dest, data, { flag: "wx" });
        }

        const receipt: InstallReceipt = {
          txId,
          id: m.id,
          version: m.version,
          source,
          packageSha256: sha256Hex(bytes),
          hasAudio,
          installedAt: new Date(this.now()).toISOString(),
          ...(own ? { packageAudio: m.audio } : {}),
        };
        await writeFile(join(staging, RECEIPT), JSON.stringify(receipt, null, 2));

        // Swap only a complete package: whatever replaces a playable song must be playable too.
        const staged = validatePackageFiles(await this.readDirFiles(staging), sha256Hex, { requireAudio: previousPlayable || hasAudio });
        if (!staged.ok) throw new CustomSongsError("E_VALIDATION", "staged package is incomplete", staged.issues);

        committing = true;
        await this.commit(m.id, txId);
        return receipt;
      } finally {
        if (!committing) await rm(staging, { recursive: true, force: true });
      }
    });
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

  /**
   * Adds the audio of a song installed without it, or replaces a file the user added earlier in place of the
   * mapper's own. The exact file is always accepted; another file only through `other` (SPEC §5.5).
   */
  async fillAudio(id: string, audioPath: string, other?: OtherAudio): Promise<InstallReceipt> {
    await this.assertManaged(id, false);
    const audio = new Uint8Array(await readFile(audioPath));
    const sha = sha256Hex(audio);
    // Measured and confirmed before the lock: a dialog must never hold it.
    let accepted: { own: OwnAudio; insteadOf: string } | undefined;
    if (other) {
      const song = await this.songForAudio(id);
      if (sha !== song.manifest.audio.sha256) {
        accepted = { own: await acceptOtherAudio(song.files, song.manifest, audio, audioExtension(audioPath), other), insteadOf: song.manifest.audio.sha256 };
      }
    }
    return this.locked(async () => {
      await this.recoverUnlocked();
      await this.assertManaged(id, false);
      const dir = this.songDir(id);
      const { files, manifest } = await this.songForAudio(id);
      const exact = sha === manifest.audio.sha256;
      // `insteadOf` differs when the song was updated while the user was being asked: what they confirmed is gone.
      if (!exact && accepted?.insteadOf !== manifest.audio.sha256) {
        throw new CustomSongsError("E_AUDIO_HASH", `this audio file does not match the song (SHA-256 ${sha.slice(0, 12)}…, expected ${manifest.audio.sha256.slice(0, 12)}…)`);
      }
      const content = exact ? withExactAudio(files, manifest, audio) : withOwnAudio(files, manifest, accepted!.own);
      const complete = validatePackageFiles(content, sha256Hex, { requireAudio: true });
      if (!complete.ok) throw new CustomSongsError("E_VALIDATION", "the song would be incomplete", complete.issues);
      const txId = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
      const staging = this.dir(".staging", txId);
      let committing = false;
      try {
        await mkdir(staging, { recursive: true });
        for (const [name, data] of content) await writeFile(join(staging, name), data);
        const old = await this.readReceipt(dir);
        const receipt: InstallReceipt = {
          txId,
          id,
          version: manifest.version,
          source: { kind: "audio-fill", file: audioPath },
          packageSha256: old?.packageSha256 ?? "",
          hasAudio: true,
          installedAt: new Date(this.now()).toISOString(),
          ...(exact ? {} : { packageAudio: manifest.audio }),
        };
        await writeFile(join(staging, RECEIPT), JSON.stringify(receipt, null, 2));
        committing = true;
        await this.commit(id, txId);
        return receipt;
      } finally {
        if (!committing) await rm(staging, { recursive: true, force: true });
      }
    });
  }

  /**
   * An installed song as its package described it, ready to get an audio file: a file the user added in place of
   * the mapper's own is left out and song.json asks for the mapper's recording again.
   */
  private async songForAudio(id: string): Promise<{ files: Map<string, Uint8Array>; manifest: SongManifest }> {
    const dir = this.songDir(id);
    const files = existsSync(dir) ? await this.readDirFiles(dir) : new Map<string, Uint8Array>();
    const v = validatePackageFiles(files, sha256Hex);
    if (!v.ok || !v.parsed) throw new CustomSongsError("E_NOT_INSTALLED", `${id} is not installed or invalid`);
    const installed = v.parsed.manifest;
    const packageAudio = (await this.readReceipt(dir))?.packageAudio;
    if (!packageAudio) return { files, manifest: installed };
    const manifest: SongManifest = { ...installed, audio: packageAudio };
    files.delete(installed.audio.file);
    files.set("song.json", new TextEncoder().encode(JSON.stringify(manifest, null, 2) + "\n"));
    return { files, manifest };
  }

  async remove(id: string): Promise<void> {
    await this.locked(async () => {
      await this.recoverUnlocked();
      await this.assertManaged(id, false);
      const dir = this.songDir(id);
      const trash = this.dir(".trash");
      await mkdir(trash, { recursive: true });
      const t = join(trash, `${id}-${randomBytes(4).toString("hex")}`);
      await rename(dir, t); // atomic disappearance for the game
      await rm(t, { recursive: true, force: true });
    });
  }
}

function isReceipt(r: unknown): r is InstallReceipt {
  if (!r || typeof r !== "object") return false;
  const o = r as Record<string, unknown>;
  const src = o.source as Record<string, unknown> | undefined;
  return (
    typeof o.txId === "string" &&
    o.txId.length > 0 &&
    typeof o.id === "string" &&
    typeof o.version === "string" &&
    typeof o.hasAudio === "boolean" &&
    typeof o.installedAt === "string" &&
    typeof o.packageSha256 === "string" &&
    (o.packageAudio === undefined || isPackageAudio(o.packageAudio)) &&
    !!src &&
    (src.kind === "index" || src.kind === "zip" || src.kind === "audio-fill")
  );
}

/** The receipt's copy of the package's `audio` block: its file name ends up in a path, so it is checked like a ZIP entry. */
function isPackageAudio(a: unknown): a is SongManifest["audio"] {
  if (!a || typeof a !== "object") return false;
  const o = a as Record<string, unknown>;
  return (
    typeof o.file === "string" &&
    /\.(ogg|mp3|wav)$/.test(o.file) &&
    !unsafeEntryReason(o.file) &&
    typeof o.sha256 === "string" &&
    /^[0-9a-f]{64}$/.test(o.sha256) &&
    typeof o.durationMs === "number" &&
    o.durationMs > 0
  );
}
