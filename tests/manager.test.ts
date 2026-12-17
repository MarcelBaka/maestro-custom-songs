import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exportPackage } from "../src/core/exporter";
import { sha256Hex } from "../src/core/hash";
import { ModManager, assertAllowedUrl, searchIndex, type TxStep } from "../src/core/manager/modManager";
import { LocalIndexServer } from "../src/core/manager/testServer";
import type { SongIndex } from "../src/core/types";
import { sampleProject, tempDir } from "./helpers";

let server: LocalIndexServer;
let root: string;
let songs: string;

function publish(id: string, version: string, opts: { freq?: number } = {}) {
  const { project, audio } = sampleProject({ id, version, freq: opts.freq });
  const full = exportPackage(project, audio, { includeAudio: true });
  const noaudio = exportPackage(project, audio, { includeAudio: false });
  server.files.set(`/releases/${full.fileName}`, full.zip);
  server.files.set(`/releases/${noaudio.fileName}`, noaudio.zip);
  return {
    audio,
    entry: {
      id,
      title: project.meta.title,
      artist: project.meta.artist,
      mapper: project.meta.mapper,
      version,
      tags: ["test", "polskie"],
      audioSha256: sha256Hex(audio),
      packages: [
        { variant: "full" as const, url: `${server.baseUrl}/releases/${full.fileName}`, sha256: full.sha256, sizeBytes: full.zip.length },
        { variant: "noaudio" as const, url: `${server.baseUrl}/releases/${noaudio.fileName}`, sha256: noaudio.sha256, sizeBytes: noaudio.zip.length },
      ],
    },
  };
}

function setIndex(entries: SongIndex["songs"]) {
  const idx: SongIndex = { formatVersion: 1, generatedAt: "2026-12-17T12:00:00Z", songs: entries };
  server.files.set("/index.json", new TextEncoder().encode(JSON.stringify(idx)));
  return idx;
}

function manager(extra: Partial<ConstructorParameters<typeof ModManager>[0]> = {}) {
  return new ModManager({ songsRoot: songs, cacheDir: join(root, "cache"), indexUrl: `${server.baseUrl}/index.json`, ...extra });
}

function installedVersion(id: string): string {
  return JSON.parse(readFileSync(join(songs, id, "song.json"), "utf8")).version;
}

beforeEach(async () => {
  server = await new LocalIndexServer().start();
  root = tempDir("mcs-mgr-");
  songs = join(root, "Gra z odstępem – Żółć", "CustomSongs");
});
afterEach(async () => {
  await server.stop();
});

describe("index, cache and search (D6)", () => {
  it("fetches, caches with TTL, revalidates with ETag and falls back offline", async () => {
    setIndex([publish("alpha.song", "1.0.0").entry]);
    let now = 1_000_000;
    const m = manager({ now: () => now });
    expect((await m.getIndex()).source).toBe("network");
    expect((await m.getIndex()).source).toBe("cache");
    now += 2 * 60 * 60 * 1000;
    expect((await m.getIndex()).source).toBe("cache-revalidated");
    expect(server.requests.filter((r) => r === "GET /index.json")).toHaveLength(2);
    await server.stop();
    now += 2 * 60 * 60 * 1000;
    const off = await m.getIndex();
    expect(off.source).toBe("cache-offline");
    expect(off.index.songs[0]!.id).toBe("alpha.song");
  });

  it("rejects an index that fails the schema", async () => {
    server.files.set("/index.json", new TextEncoder().encode('{"formatVersion":1,"songs":[]}'));
    await expect(manager().getIndex()).rejects.toThrow(/validation/);
  });

  it("searches case- and diacritic-insensitively", () => {
    const idx: SongIndex = {
      formatVersion: 1,
      generatedAt: "2026-12-17T12:00:00Z",
      songs: [
        { id: "a.song", title: "Łódź nocą", artist: "Zespół", mapper: "m", version: "1.0.0", audioSha256: "0".repeat(64), packages: [] as never },
        { id: "b.song", title: "Other", artist: "Band", mapper: "m", version: "1.0.0", tags: ["rock"], audioSha256: "0".repeat(64), packages: [] as never },
      ],
    };
    expect(searchIndex(idx, "lodz").map((s) => s.id)).toEqual(["a.song"]);
    expect(searchIndex(idx, "ZESPOL noca").map((s) => s.id)).toEqual(["a.song"]);
    expect(searchIndex(idx, "rock").map((s) => s.id)).toEqual(["b.song"]);
    expect(searchIndex(idx, "")).toHaveLength(2);
  });

  it("allows https everywhere and http only on loopback", () => {
    expect(() => assertAllowedUrl("https://raw.githubusercontent.com/x/y/main/index.json")).not.toThrow();
    expect(() => assertAllowedUrl("http://127.0.0.1:9/index.json")).not.toThrow();
    expect(() => assertAllowedUrl("http://example.org/index.json")).toThrow(/https/);
    expect(() => assertAllowedUrl("file:///C:/x.json")).toThrow();
  });
});

describe("install, update, fill audio, remove (D6)", () => {
  it("installs from the index into a path with spaces and Polish characters", async () => {
    const idx = setIndex([publish("alpha.song", "1.0.0").entry]);
    const m = manager();
    const r = await m.installFromIndex(idx, "alpha.song");
    expect(r.version).toBe("1.0.0");
    const list = await m.listInstalled();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "alpha.song", valid: true, hasAudio: true });
    expect(readdirSync(songs).filter((d) => !d.startsWith("."))).toEqual(["alpha.song"]);
    expect(existsSync(join(songs, ".staging")) ? readdirSync(join(songs, ".staging")) : []).toEqual([]);
  });

  it("installs from a local ZIP", async () => {
    const { project, audio } = sampleProject({ id: "local.song" });
    const zipPath = join(root, "local song – ż.zip");
    writeFileSync(zipPath, exportPackage(project, audio, { includeAudio: true }).zip);
    const r = await manager().installFromZipFile(zipPath);
    expect(r.source).toEqual({ kind: "zip", file: zipPath });
    expect((await manager().listInstalled())[0]!.valid).toBe(true);
  });

  it("updates to a newer version and reports available updates", async () => {
    const v1 = publish("alpha.song", "1.0.0");
    const m = manager();
    await m.installFromIndex(setIndex([v1.entry]), "alpha.song");
    const idx2 = setIndex([publish("alpha.song", "1.1.0").entry]);
    expect(await m.checkUpdates(idx2)).toEqual([{ id: "alpha.song", installed: "1.0.0", available: "1.1.0", audioRequired: false }]);
    expect((await m.update(idx2, "alpha.song"))?.version).toBe("1.1.0");
    expect(installedVersion("alpha.song")).toBe("1.1.0");
    expect(await m.update(idx2, "alpha.song")).toBeUndefined();
  });

  it("installs the no-audio variant, then fills audio verified by SHA-256", async () => {
    const pub = publish("alpha.song", "1.0.0");
    const m = manager();
    await m.installFromIndex(setIndex([pub.entry]), "alpha.song", "noaudio");
    expect((await m.listInstalled())[0]).toMatchObject({ valid: true, hasAudio: false });

    const wrong = join(root, "wrong.wav");
    writeFileSync(wrong, sampleProject({ freq: 300 }).audio);
    await expect(m.fillAudio("alpha.song", wrong)).rejects.toThrow(/does not match/);

    const right = join(root, "mój plik audio.wav");
    writeFileSync(right, pub.audio);
    await m.fillAudio("alpha.song", right);
    expect((await m.listInstalled())[0]).toMatchObject({ valid: true, hasAudio: true });
  });

  it("removes a song", async () => {
    const m = manager();
    await m.installFromIndex(setIndex([publish("alpha.song", "1.0.0").entry]), "alpha.song");
    await m.remove("alpha.song");
    expect(await m.listInstalled()).toEqual([]);
    await expect(m.remove("alpha.song")).rejects.toThrow(/not installed/);
  });
});

describe("integrity and path safety (D7)", () => {
  it("verifies SHA-256 before extracting anything", async () => {
    const pub = publish("alpha.song", "1.0.0");
    pub.entry.packages[0]!.sha256 = "f".repeat(64);
    const m = manager();
    await expect(m.installFromIndex(setIndex([pub.entry]), "alpha.song")).rejects.toThrow(/SHA-256 mismatch/);
    expect(existsSync(join(songs, ".staging")) ? readdirSync(join(songs, ".staging")) : []).toEqual([]);
    expect(existsSync(join(songs, "alpha.song"))).toBe(false);
  });

  it("rejects a truncated download", async () => {
    const pub = publish("alpha.song", "1.0.0");
    server.truncate.add(new URL(pub.entry.packages[0]!.url).pathname);
    await expect(manager().installFromIndex(setIndex([pub.entry]), "alpha.song")).rejects.toThrow(/size|SHA/);
  });

  it("rejects a malicious ZIP (traversal) even when its hash matches the index", async () => {
    const evil = zipSync({ "song.json": new TextEncoder().encode("{}"), "../../../evil.json": new TextEncoder().encode("{}") });
    server.files.set("/releases/evil.zip", evil);
    const pub = publish("alpha.song", "1.0.0");
    pub.entry.packages = [{ variant: "full", url: `${server.baseUrl}/releases/evil.zip`, sha256: sha256Hex(evil), sizeBytes: evil.length }];
    await expect(manager().installFromIndex(setIndex([pub.entry]), "alpha.song")).rejects.toThrow(/unsafe ZIP/);
    expect(existsSync(join(root, "evil.json"))).toBe(false);
  });

  it("rejects a package whose id differs from the index entry", async () => {
    const pub = publish("alpha.song", "1.0.0");
    const other = publish("other.song", "1.0.0");
    pub.entry.packages = other.entry.packages;
    await expect(manager().installFromIndex(setIndex([pub.entry]), "alpha.song")).rejects.toThrow(/does not match index/);
  });

  it("rejects a local ZIP with a note past the end", async () => {
    const { project, audio } = sampleProject({ id: "bad.song" });
    // craft a valid export, then tamper the beatmap inside and re-zip
    const ok = exportPackage(project, audio, { includeAudio: true });
    const { unzipSync } = await import("fflate");
    const entries = unzipSync(ok.zip);
    const bm = JSON.parse(new TextDecoder().decode(entries["normal.beatmap.json"]));
    bm.notes.push({ t: 999999, lane: 0, type: "tap" });
    entries["normal.beatmap.json"] = new TextEncoder().encode(JSON.stringify(bm));
    const p = join(root, "bad.zip");
    writeFileSync(p, zipSync(entries));
    await expect(manager().installFromZipFile(p)).rejects.toThrow(/validation/);
  });
});

describe("transactions and recovery (D8)", () => {
  const steps: TxStep[] = ["staged", "journal-swapping", "backup-moved", "new-moved"];
  for (const crashAt of steps) {
    it(`interrupted update at "${crashAt}" recovers a working version`, async () => {
      const m = manager();
      await m.installFromIndex(setIndex([publish("alpha.song", "1.0.0").entry]), "alpha.song");
      const idx2 = setIndex([publish("alpha.song", "2.0.0").entry]);

      const crashing = manager({
        onStep: (s) => {
          if (s === crashAt) throw new Error(`simulated crash at ${s}`);
        },
      });
      await expect(crashing.update(idx2, "alpha.song")).rejects.toThrow(/simulated crash/);

      const report = await manager().recover();
      const list = await manager().listInstalled();
      expect(list).toHaveLength(1);
      expect(list[0]!.valid).toBe(true);
      expect(list[0]!.hasAudio).toBe(true);
      // before the new folder is in place we roll back to 1.0.0; afterwards we keep 2.0.0
      const expected = crashAt === "new-moved" ? "2.0.0" : "1.0.0";
      expect(installedVersion("alpha.song")).toBe(expected);
      if (crashAt === "new-moved") expect(report.committed).toEqual(["alpha.song"]);
      for (const d of [".staging", ".backup", ".tx"]) {
        expect(existsSync(join(songs, d)) ? readdirSync(join(songs, d)) : []).toEqual([]);
      }
      // the manager keeps working after recovery
      expect((await manager().update(idx2, "alpha.song"))?.version ?? installedVersion("alpha.song")).toBe("2.0.0");
    });
  }

  it("interrupted fresh install leaves nothing half-installed", async () => {
    const idx = setIndex([publish("alpha.song", "1.0.0").entry]);
    const crashing = manager({ onStep: (s) => { if (s === "backup-moved") throw new Error("crash"); } });
    await expect(crashing.installFromIndex(idx, "alpha.song")).rejects.toThrow("crash");
    await manager().recover();
    expect(await manager().listInstalled()).toEqual([]);
  });
});
