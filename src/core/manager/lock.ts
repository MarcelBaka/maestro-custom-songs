import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { CustomSongsError } from "../errors";

export const LOCK_FILE = ".lock";

const chains = new Map<string, Promise<unknown>>();

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * One writer at a time for a CustomSongs folder (SPEC §5.3): an in-process queue (several ModManager
 * instances in one Electron main process) plus a `.lock` file against other processes. A lock file whose
 * owner process is gone, or that is older than `staleMs`, is taken over.
 */
export async function withSongsLock<T>(songsRoot: string, fn: () => Promise<T>, opts: { timeoutMs?: number; staleMs?: number } = {}): Promise<T> {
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

async function withLockFile<T>(songsRoot: string, fn: () => Promise<T>, opts: { timeoutMs?: number; staleMs?: number }): Promise<T> {
  await mkdir(songsRoot, { recursive: true });
  const path = join(songsRoot, LOCK_FILE);
  const token = randomBytes(8).toString("hex");
  const deadline = Date.now() + (opts.timeoutMs ?? 30_000);
  const staleMs = opts.staleMs ?? 10 * 60_000;
  for (;;) {
    try {
      await writeFile(path, JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }), { flag: "wx" });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let holder: { pid?: number; createdAt?: number } = {};
      try {
        holder = JSON.parse(await readFile(path, "utf8"));
      } catch {
        holder = {};
      }
      const stale = !holder.pid || !pidAlive(holder.pid) || Date.now() - (holder.createdAt ?? 0) > staleMs;
      if (stale) {
        await rm(path, { force: true });
        continue;
      }
      if (Date.now() > deadline) throw new CustomSongsError("E_LOCKED", `CustomSongs is locked by process ${holder.pid}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    return await fn();
  } finally {
    try {
      const cur = JSON.parse(await readFile(path, "utf8"));
      if (cur.token === token) await rm(path, { force: true });
    } catch {
      /* already gone */
    }
  }
}
