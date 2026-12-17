/**
 * Regressions from the review of 3e41e69:
 *  1. a ZIP with the same id replaced a song folder added by hand;
 *  2. an update to a no-audio release that needs different audio deleted the working audio.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CustomSongsError } from "../src/core/errors";
import { exportPackage } from "../src/core/exporter";
import { sha256Hex } from "../src/core/hash";
import { withSongsLock, LOCK_FILE, TAKEOVER_FILE } from "../src/core/manager/lock";
import { ModManager, type TxStep } from "../src/core/manager/modManager";
import { planUpdate } from "../src/core/manager/plan";
import { LocalIndexServer } from "../src/core/manager/testServer";
import type { IndexSong, SongIndex } from "../src/core/types";
import { validatePackageFiles } from "../src/core/validate";
import { sampleProject, tempDir } from "./helpers";

let server: LocalIndexServer;
let root: string;
let songs: string;
const ID = "alpha.song";

interface Release {
  audio: Uint8Array;
  zipPath: string;
  entry: IndexSong;
}

/** Builds a release; `variants` decides which packages the index offers. */
function release(version: string, opts: { freq?: number; audio?: Uint8Array; audioExt?: "wav" | "ogg"; variants?: Array<"full" | "noaudio"> } = {}): Release {
  const { project, audio: generated } = sampleProject({ id: ID, version, freq: opts.freq });
  const audio = opts.audio ?? generated;
  project.audio = { path: `audio.${opts.audioExt ?? "wav"}`, durationMs: project.audio!.durationMs, sha256: sha256Hex(audio) };
  const variants = opts.variants ?? ["full", "noaudio"];
  const packages: IndexSong["packages"] = [];
  let zipPath = "";
  for (const variant of variants) {
    const r = exportPackage(project, audio, { includeAudio: variant === "full" });
    server.files.set(`/releases/${r.fileName}`, r.zip);
    const p = join(root, r.fileName);
    writeFileSync(p, r.zip);
    if (!zipPath || variant === "full") zipPath = p;
    packages.push({ variant, url: `${server.baseUrl}/releases/${r.fileName}`, sha256: r.sha256, sizeBytes: r.zip.length });
  }
  return {
    audio,
    zipPath,
    entry: { id: ID, title: project.meta.title, artist: project.meta.artist, mapper: project.meta.mapper, version, audioSha256: sha256Hex(audio), packages },
  };
}

function index(...entries: IndexSong[]): SongIndex {
  const idx: SongIndex = { formatVersion: 1, generatedAt: "2026-12-17T12:00:00Z", songs: entries };
  server.files.set("/index.json", new TextEncoder().encode(JSON.stringify(idx)));
  return idx;
}

function manager(extra: Partial<ConstructorParameters<typeof ModManager>[0]> = {}) {
  return new ModManager({ songsRoot: songs, cacheDir: join(root, "cache"), indexUrl: `${server.baseUrl}/index.json`, ...extra });
}

/** relative path → SHA-256 of every file under dir (dotfiles included). */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[relative(dir, p).replace(/\\/g, "/")] = sha256Hex(readFileSync(p));
    }
  };
  walk(dir);
  return out;
}

function songDir() {
  return join(songs, ID);
}

function version(): string {
  return JSON.parse(readFileSync(join(songDir(), "song.json"), "utf8")).version;
}

/** The installed song validates on its own files, including its audio. */
function assertPlayable(expectedVersion: string) {
  const files = new Map(
    readdirSync(songDir())
      .filter((f) => !f.startsWith("."))
      .map((f) => [f, new Uint8Array(readFileSync(join(songDir(), f)))] as const),
  );
  const v = validatePackageFiles(files, sha256Hex, { requireAudio: true });
  expect(v.issues).toEqual([]);
  expect(v.parsed?.manifest.version).toBe(expectedVersion);
}

function assertNoLeftovers() {
  for (const d of [".staging", ".backup", ".tx", ".trash"]) {
    expect(existsSync(join(songs, d)) ? readdirSync(join(songs, d)) : [], d).toEqual([]);
  }
  expect(existsSync(join(songs, LOCK_FILE))).toBe(false);
}

async function expectCode(p: Promise<unknown>, code: string) {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(CustomSongsError);
    expect((e as CustomSongsError).code).toBe(code);
    return e as CustomSongsError;
  }
  throw new Error(`expected ${code}, operation succeeded`);
}

/** Unzips a release by hand into CustomSongs/<id>/ — what a user copying files would do. */
function installByHand(r: Release) {
  mkdirSync(songDir(), { recursive: true });
  for (const [name, data] of Object.entries(unzipSync(new Uint8Array(readFileSync(r.zipPath))))) writeFileSync(join(songDir(), name), data);
}

beforeEach(async () => {
  server = await new LocalIndexServer().start();
  root = tempDir("mcs-safety-");
  songs = join(root, "Gra – Żółć", "CustomSongs");
});
afterEach(async () => {
  await server.stop();
});

describe("1. songs added by hand are never replaced (E_INSTALL_CONFLICT)", () => {
  it("installing a ZIP with the same id is refused and the manual files stay byte-identical", async () => {
    const v1 = release("1.0.0");
    const v2 = release("2.0.0", { freq: 500 });
    installByHand(v1);
    const before = snapshot(songDir());

    const err = await expectCode(manager().installFromZipFile(v2.zipPath), "E_INSTALL_CONFLICT");
    expect(err.message).toMatch(/not installed by this app/);
    expect(snapshot(songDir())).toEqual(before);
    expect(version()).toBe("1.0.0");
    assertNoLeftovers();
  });

  it("refuses install from the index, update, audio fill and removal of a manual folder", async () => {
    const v1 = release("1.0.0");
    const v2 = release("2.0.0", { freq: 500 });
    installByHand(v1);
    const before = snapshot(songDir());
    const idx = index(v2.entry);
    const audioFile = join(root, "a.wav");
    writeFileSync(audioFile, v1.audio);
    const m = manager();

    await expectCode(m.installFromIndex(idx, ID), "E_INSTALL_CONFLICT");
    await expectCode(m.update(idx, ID), "E_INSTALL_CONFLICT");
    await expectCode(m.fillAudio(ID, audioFile), "E_INSTALL_CONFLICT");
    await expectCode(m.remove(ID), "E_INSTALL_CONFLICT");
    expect(snapshot(songDir())).toEqual(before);
    expect(server.requests.filter((r) => r.includes("/releases/"))).toEqual([]); // refused before downloading
    expect(await m.checkUpdates(idx)).toEqual([]);

    const listed = (await m.listInstalled())[0]!;
    expect(listed).toMatchObject({ id: ID, ownership: "manual", valid: true });
    expect(planUpdate(v2.entry, listed)).toBeUndefined();
    assertNoLeftovers();
  });

  const uncertain: Array<[string, (dir: string) => void]> = [
    ["malformed JSON", (d) => writeFileSync(join(d, ".install.json"), "{ nope")],
    ["missing fields", (d) => writeFileSync(join(d, ".install.json"), JSON.stringify({ id: ID }))],
    [
      "receipt for another id",
      (d) => {
        const r = JSON.parse(readFileSync(join(d, ".install.json"), "utf8"));
        writeFileSync(join(d, ".install.json"), JSON.stringify({ ...r, id: "other.song" }));
      },
    ],
    [
      "song.json replaced by hand (version differs from receipt)",
      (d) => {
        const m = JSON.parse(readFileSync(join(d, "song.json"), "utf8"));
        writeFileSync(join(d, "song.json"), JSON.stringify({ ...m, version: "9.9.9" }));
      },
    ],
  ];
  for (const [name, tamper] of uncertain) {
    it(`treats an uncertain receipt (${name}) as a conflict`, async () => {
      const v1 = release("1.0.0");
      const v2 = release("2.0.0", { freq: 500 });
      await manager().installFromZipFile(v1.zipPath);
      tamper(songDir());
      const before = snapshot(songDir());
      await expectCode(manager().installFromZipFile(v2.zipPath), "E_INSTALL_CONFLICT");
      await expectCode(manager().remove(ID), "E_INSTALL_CONFLICT");
      expect(snapshot(songDir())).toEqual(before);
      expect((await manager().listInstalled())[0]!.ownership).toBe("uncertain");
    });
  }

  it("still updates a song this app installed (ZIP → index update → ZIP reinstall → remove)", async () => {
    const v1 = release("1.0.0");
    await manager().installFromZipFile(v1.zipPath);
    expect((await manager().listInstalled())[0]).toMatchObject({ ownership: "managed", version: "1.0.0" });

    const v2 = release("2.0.0", { freq: 500 });
    expect((await manager().update(index(v2.entry), ID))?.version).toBe("2.0.0");
    assertPlayable("2.0.0");
    const v3 = release("3.0.0", { freq: 600 });
    expect((await manager().installFromZipFile(v3.zipPath)).version).toBe("3.0.0");
    assertPlayable("3.0.0");
    await manager().remove(ID);
    expect(existsSync(songDir())).toBe(false);
    assertNoLeftovers();
  });
});

describe("2. updating to a no-audio release keeps a playable song", () => {
  async function installV1() {
    const v1 = release("1.0.0", { freq: 440 });
    await manager().installFromIndex(index(v1.entry), ID, "full");
    assertPlayable("1.0.0");
    return v1;
  }

  it("carries over the previous file when its SHA-256 matches, under the name the new manifest expects", async () => {
    const v1 = await installV1();
    // same audio bytes, but the new manifest calls it audio.ogg
    const v2 = release("2.0.0", { audio: v1.audio, audioExt: "ogg", variants: ["noaudio"] });
    const idx = index(v2.entry);
    expect(planUpdate(v2.entry, (await manager().listInstalled())[0])?.audioRequired).toBe(false);
    expect((await manager().update(idx, ID))?.hasAudio).toBe(true);
    assertPlayable("2.0.0");
    expect(readdirSync(songDir()).filter((f) => f.startsWith("audio."))).toEqual(["audio.ogg"]);
    expect(sha256Hex(readFileSync(join(songDir(), "audio.ogg")))).toBe(sha256Hex(v1.audio));
    assertNoLeftovers();
  });

  it("refuses with E_AUDIO_REQUIRED instead of deleting the working audio (also what a cancelled dialog leads to)", async () => {
    await installV1();
    const before = snapshot(songDir());
    const v2 = release("2.0.0", { freq: 700, variants: ["noaudio"] });
    const idx = index(v2.entry);
    const listed = (await manager().listInstalled())[0]!;
    expect(planUpdate(v2.entry, listed)).toEqual({ version: "2.0.0", variant: "noaudio", audioRequired: true });
    expect((await manager().checkUpdates(idx))[0]?.audioRequired).toBe(true);

    const err = await expectCode(manager().update(idx, ID), "E_AUDIO_REQUIRED");
    expect(err.details).toMatchObject({ id: ID, expectedSha256: v2.entry.audioSha256 });
    expect(snapshot(songDir())).toEqual(before);
    assertPlayable("1.0.0");
    assertNoLeftovers();
  });

  it("accepts the correct file picked in the dialog and swaps only then", async () => {
    await installV1();
    const v2 = release("2.0.0", { freq: 700, variants: ["noaudio"] });
    const picked = join(root, "nowe audio – v2.wav");
    writeFileSync(picked, v2.audio);
    const r = await manager().update(index(v2.entry), ID, { audioPath: picked });
    expect(r).toMatchObject({ version: "2.0.0", hasAudio: true });
    assertPlayable("2.0.0");
    assertNoLeftovers();
  });

  it("rejects a picked file with the wrong SHA-256 and keeps the previous version", async () => {
    const v1 = await installV1();
    const before = snapshot(songDir());
    const v2 = release("2.0.0", { freq: 700, variants: ["noaudio"] });
    const wrong = join(root, "wrong.wav");
    writeFileSync(wrong, v1.audio); // the OLD audio is not what v2 needs
    await expectCode(manager().update(index(v2.entry), ID, { audioPath: wrong }), "E_AUDIO_HASH");
    expect(snapshot(songDir())).toEqual(before);
    assertPlayable("1.0.0");
    assertNoLeftovers();
  });

  const steps: TxStep[] = ["staged", "journal-swapping", "backup-moved", "new-moved"];
  for (const crashAt of steps) {
    it(`an update with picked audio interrupted at "${crashAt}" leaves a playable version`, async () => {
      await installV1();
      const before = snapshot(songDir());
      const v2 = release("2.0.0", { freq: 700, variants: ["noaudio"] });
      const picked = join(root, "v2.wav");
      writeFileSync(picked, v2.audio);
      const crashing = manager({ onStep: (s) => { if (s === crashAt) throw new Error(`crash at ${s}`); } });
      await expect(crashing.update(index(v2.entry), ID, { audioPath: picked })).rejects.toThrow(/crash/);

      await manager().recover();
      if (crashAt === "new-moved") assertPlayable("2.0.0");
      else {
        assertPlayable("1.0.0");
        expect(snapshot(songDir())).toEqual(before);
      }
      assertNoLeftovers();
    });
  }

  it("a fresh no-audio install still ends in the 'needs audio' state", async () => {
    const v1 = release("1.0.0", { variants: ["noaudio"] });
    await manager().installFromIndex(index(v1.entry), ID, "noaudio");
    expect((await manager().listInstalled())[0]).toMatchObject({ valid: true, hasAudio: false, ownership: "managed" });
  });

  it("a song that never had audio can move to another no-audio release (nothing playable is lost)", async () => {
    const v1 = release("1.0.0", { variants: ["noaudio"] });
    await manager().installFromIndex(index(v1.entry), ID, "noaudio");
    const v2 = release("2.0.0", { freq: 700, variants: ["noaudio"] });
    expect((await manager().update(index(v2.entry), ID))?.version).toBe("2.0.0");
    expect((await manager().listInstalled())[0]).toMatchObject({ version: "2.0.0", hasAudio: false, valid: true });
  });
});

describe("shared lock and read-only listing", () => {
  it("listing never runs recovery, so an active install keeps its staging folder", async () => {
    await manager().installFromZipFile(release("1.0.0").zipPath);
    mkdirSync(join(songs, ".staging", "active-tx"), { recursive: true });
    mkdirSync(join(songs, ".tx"), { recursive: true });
    writeFileSync(join(songs, ".tx", "active-tx.json"), JSON.stringify({ txId: "active-tx", id: ID, state: "prepared" }));
    const before = snapshot(songs);
    await manager().listInstalled();
    await manager().checkUpdates(index());
    expect(snapshot(songs)).toEqual(before);
  });

  it("serializes concurrent writers on the same CustomSongs folder", async () => {
    const order: string[] = [];
    const slow = (name: string) => withSongsLock(songs, async () => {
      order.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, 50));
      order.push(`${name}:end`);
    });
    await Promise.all([slow("a"), slow("b"), slow("c")]);
    expect(order).toEqual(["a:start", "a:end", "b:start", "b:end", "c:start", "c:end"]);
  });

  it("concurrent installs through separate managers all succeed", async () => {
    const v1 = release("1.0.0");
    const v2 = release("2.0.0", { freq: 500 });
    await manager().installFromZipFile(v1.zipPath);
    await Promise.all([manager().installFromZipFile(v2.zipPath), manager().listInstalled(), manager().recover()]);
    assertPlayable("2.0.0");
    assertNoLeftovers();
  });

  it("waits for a lock held by another live process and takes over a stale one", async () => {
    mkdirSync(songs, { recursive: true });
    writeFileSync(join(songs, LOCK_FILE), JSON.stringify({ pid: process.pid, token: "other", createdAt: Date.now() }));
    await expectCode(withSongsLock(songs, async () => 1, { timeoutMs: 250 }), "E_LOCKED");
    writeFileSync(join(songs, LOCK_FILE), JSON.stringify({ pid: 2 ** 22 + 12345, token: "dead", createdAt: Date.now() }));
    expect(await withSongsLock(songs, async () => 42)).toBe(42);
    expect(existsSync(join(songs, LOCK_FILE))).toBe(false);
  });
});

describe("review of PR #1: cross-process lock", () => {
  function runWorkers(n: number, iterations: number, holdMs: number, log: string): Promise<number[]> {
    const worker = join(__dirname, "workers", "lockWorker.ts");
    return Promise.all(
      Array.from({ length: n }, () =>
        new Promise<number>((res) => {
          const p = spawn(process.execPath, ["--import", "tsx", worker, songs, log, String(iterations), String(holdMs)], { stdio: "ignore" });
          p.on("exit", (code) => res(code ?? -1));
        }),
      ),
    );
  }

  function checkLog(log: string, expectedSections: number) {
    const lines = readFileSync(log, "utf8").trim().split("\n");
    expect(lines.filter((l) => !/^(enter|exit) \d+$/.test(l))).toEqual([]); // no OVERLAP / ERROR
    expect(lines.length).toBe(expectedSections * 2);
    for (let i = 0; i < lines.length; i += 2) {
      expect(lines[i]!.replace("enter", "exit")).toBe(lines[i + 1]); // strictly enter/exit pairs, never interleaved
    }
  }

  it("never lets two processes into the critical section", async () => {
    mkdirSync(songs, { recursive: true });
    const log = join(root, "lock.log");
    writeFileSync(log, "");
    expect(await runWorkers(4, 6, 10, log)).toEqual([0, 0, 0, 0]);
    checkLog(log, 24);
    expect(existsSync(join(songs, LOCK_FILE))).toBe(false);
    expect(existsSync(join(songs, TAKEOVER_FILE))).toBe(false);
  }, 120_000);

  it("lets exactly one process at a time take over a stale lock that several see at once", async () => {
    mkdirSync(songs, { recursive: true });
    writeFileSync(join(songs, LOCK_FILE), JSON.stringify({ pid: 2 ** 22 + 4242, token: "dead", createdAt: Date.now() }));
    const log = join(root, "lock.log");
    writeFileSync(log, "");
    expect(await runWorkers(5, 3, 5, log)).toEqual([0, 0, 0, 0, 0]);
    checkLog(log, 15);
  }, 120_000);

  it("does not treat an unreadable (mid-creation) lock as abandoned", async () => {
    mkdirSync(songs, { recursive: true });
    writeFileSync(join(songs, LOCK_FILE), ""); // what a reader could see while a lock is being written
    await expectCode(withSongsLock(songs, async () => 1, { timeoutMs: 300 }), "E_LOCKED");
    expect(existsSync(join(songs, LOCK_FILE))).toBe(true);
  });

  it("takes over an unreadable lock only once it is older than staleMs", async () => {
    mkdirSync(songs, { recursive: true });
    const lock = join(songs, LOCK_FILE);
    writeFileSync(lock, "");
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    expect(await withSongsLock(songs, async () => "ok", { staleMs: 30_000 })).toBe("ok");
    expect(existsSync(lock)).toBe(false);
  });

  it("removes an abandoned takeover lock left by a crashed process", async () => {
    mkdirSync(songs, { recursive: true });
    writeFileSync(join(songs, LOCK_FILE), JSON.stringify({ pid: 2 ** 22 + 77, token: "dead", createdAt: Date.now() }));
    writeFileSync(join(songs, TAKEOVER_FILE), JSON.stringify({ pid: 2 ** 22 + 78, token: "crashed", createdAt: Date.now() - 120_000 }));
    expect(await withSongsLock(songs, async () => "ok", { timeoutMs: 5_000 })).toBe("ok");
    expect(existsSync(join(songs, TAKEOVER_FILE))).toBe(false);
  });
});

describe("review of PR #1: damaged song.json does not break the list", () => {
  for (const content of ["null", "[]", "42", '"text"']) {
    it(`song.json = ${content} → listed as uncertain, writes refused`, async () => {
      const v1 = release("1.0.0");
      await manager().installFromZipFile(v1.zipPath);
      writeFileSync(join(songDir(), "song.json"), content);
      const list = await manager().listInstalled();
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id: ID, ownership: "uncertain", valid: false });
      expect(list[0]!.ownershipReason).toMatch(/not a JSON object/);
      await expectCode(manager().installFromZipFile(release("2.0.0", { freq: 500 }).zipPath), "E_INSTALL_CONFLICT");
    });
  }

  it("a damaged transaction journal does not abort recovery", async () => {
    await manager().installFromZipFile(release("1.0.0").zipPath);
    mkdirSync(join(songs, ".tx"), { recursive: true });
    writeFileSync(join(songs, ".tx", "a.json"), "null");
    writeFileSync(join(songs, ".tx", "b.json"), JSON.stringify({ txId: "x", id: "../../evil", state: "swapping" }));
    const report = await manager().recover();
    expect(report.cleaned).toEqual(expect.arrayContaining([".tx/a.json", ".tx/b.json"]));
    assertPlayable("1.0.0");
    assertNoLeftovers();
  });
});
