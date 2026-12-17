import { randomBytes } from "node:crypto";
import { link, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { CustomSongsError } from "../errors";

export const LOCK_FILE = ".lock";
/** Short-lived lock that serializes every deletion of `.lock` (stale takeover and release). */
export const TAKEOVER_FILE = ".lock.takeover";

export interface LockOptions {
  /** How long to wait for the lock before E_LOCKED. */
  timeoutMs?: number;
  /** A lock older than this is stale even if its pid looks alive (pid reuse, crashed host). */
  staleMs?: number;
  /** A takeover lock older than this is abandoned (it is only held for a few file operations). */
  takeoverStaleMs?: number;
}

interface LockRecord {
  pid: number;
  token: string;
  createdAt: number;
}

const chains = new Map<string, Promise<unknown>>();

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One writer at a time for a CustomSongs folder (SPEC §5.3): an in-process queue (several ModManager
 * instances in one Electron main process) plus a `.lock` file against other processes.
 */
export async function withSongsLock<T>(songsRoot: string, fn: () => Promise<T>, opts: LockOptions = {}): Promise<T> {
  const key = resolve(songsRoot).toLowerCase();
  const prev = chains.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  const chained = prev.then(() => mine);
  chains.set(key, chained);
  await prev.catch(() => undefined);
  try {
    return await withLockFile(songsRoot, fn, opts);
  } finally {
    release();
    if (chains.get(key) === chained) chains.delete(key);
  }
}

/**
 * Creates `path` exclusively, with its complete content already in place: the record is written to a
 * private temp file and hard-linked to `path` (link fails with EEXIST when `path` exists). A reader can
 * therefore never see a half-written lock. File systems without hard links fall back to an exclusive
 * create; readers treat an unreadable lock as busy (never as abandoned) until it is older than staleMs.
 */
async function createExclusive(path: string, record: LockRecord): Promise<boolean> {
  const tmp = `${path}.${record.token}.tmp`;
  await writeFile(tmp, JSON.stringify(record), { flag: "wx" });
  try {
    await link(tmp, path);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EEXIST") return false;
    if (code === "EPERM" || code === "ENOTSUP" || code === "ENOSYS" || code === "EXDEV") {
      try {
        await writeFile(path, JSON.stringify(record), { flag: "wx" });
        return true;
      } catch (e2) {
        if ((e2 as NodeJS.ErrnoException).code === "EEXIST") return false;
        throw e2;
      }
    }
    throw e;
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

/** Reads a lock; `undefined` = gone. An unreadable record is reported with its file age only. */
async function inspect(path: string): Promise<{ record?: LockRecord; ageMs: number } | undefined> {
  let mtime: number;
  try {
    mtime = (await stat(path)).mtimeMs;
  } catch {
    return undefined;
  }
  try {
    const r = JSON.parse(await readFile(path, "utf8")) as LockRecord;
    if (typeof r?.pid === "number" && typeof r.token === "string" && typeof r.createdAt === "number") {
      return { record: r, ageMs: Date.now() - r.createdAt };
    }
  } catch {
    /* unreadable: being created, or damaged */
  }
  return { ageMs: Date.now() - mtime };
}

function isStale(info: { record?: LockRecord; ageMs: number }, staleMs: number): boolean {
  if (info.ageMs > staleMs) return true;
  // An unreadable lock is never assumed abandoned: it may be mid-creation on a file system without links.
  return !!info.record && !pidAlive(info.record.pid);
}

/**
 * Runs `fn` while holding the takeover lock. Every deletion of `.lock` happens inside it, so two processes
 * can never both delete a stale lock and then delete each other's fresh one.
 */
async function withTakeover<T>(songsRoot: string, fn: () => Promise<T>, takeoverStaleMs: number, deadline: number): Promise<T> {
  const path = join(songsRoot, TAKEOVER_FILE);
  const token = randomBytes(8).toString("hex");
  for (;;) {
    if (await createExclusive(path, { pid: process.pid, token, createdAt: Date.now() })) break;
    const info = await inspect(path);
    if (info && info.ageMs > takeoverStaleMs) {
      // Held for milliseconds by design; one this old belongs to a crashed process. Remove it only if it is
      // still the same file we judged (compare-by-content), otherwise retry.
      const again = await inspect(path);
      if (again && again.ageMs > takeoverStaleMs && (again.record?.token ?? "?") === (info.record?.token ?? "?")) {
        await unlink(path).catch(() => undefined);
      }
      continue;
    }
    if (Date.now() > deadline) throw new CustomSongsError("E_LOCKED", "CustomSongs lock takeover is busy");
    await sleep(20 + Math.random() * 30);
  }
  try {
    return await fn();
  } finally {
    const cur = await inspect(path);
    if (cur?.record?.token === token) await unlink(path).catch(() => undefined);
  }
}

async function withLockFile<T>(songsRoot: string, fn: () => Promise<T>, opts: LockOptions): Promise<T> {
  await mkdir(songsRoot, { recursive: true });
  const path = join(songsRoot, LOCK_FILE);
  const token = randomBytes(8).toString("hex");
  const deadline = Date.now() + (opts.timeoutMs ?? 30_000);
  const staleMs = opts.staleMs ?? 10 * 60_000;
  const takeoverStaleMs = opts.takeoverStaleMs ?? 30_000;

  for (;;) {
    if (await createExclusive(path, { pid: process.pid, token, createdAt: Date.now() })) break;
    const seen = await inspect(path);
    if (seen && isStale(seen, staleMs)) {
      // Delete only the exact lock we judged stale, and only under the takeover lock.
      await withTakeover(
        songsRoot,
        async () => {
          const now = await inspect(path);
          const same = now && (now.record ? now.record.token === seen.record?.token : !seen.record);
          if (same && isStale(now, staleMs)) await unlink(path).catch(() => undefined);
        },
        takeoverStaleMs,
        deadline,
      );
      continue;
    }
    if (Date.now() > deadline) {
      throw new CustomSongsError("E_LOCKED", `CustomSongs is locked${seen?.record ? ` by process ${seen.record.pid}` : ""}`);
    }
    await sleep(50 + Math.random() * 50);
  }

  try {
    return await fn();
  } finally {
    // Release under the takeover lock too, so it cannot race a takeover that replaced our lock.
    await withTakeover(
      songsRoot,
      async () => {
        const cur = await inspect(path);
        if (cur?.record?.token === token) await unlink(path).catch(() => undefined);
      },
      takeoverStaleMs,
      Date.now() + 30_000,
    ).catch(() => undefined);
  }
}
