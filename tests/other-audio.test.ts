/** A different file of the same song (SPEC §5.5): shared maps come without the music, and nobody else has the exact file. */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CustomSongsError } from "../src/core/errors";
import { exportPackage } from "../src/core/exporter";
import { sha256Hex } from "../src/core/hash";
import * as arg from "../src/core/ipc-args";
import { ModManager, type TxStep } from "../src/core/manager/modManager";
import { formatLength, type OtherAudio } from "../src/core/manager/other-audio";
import { planUpdate } from "../src/core/manager/plan";
import { LocalIndexServer } from "../src/core/manager/testServer";
import type { Note, IndexSong, SongIndex, SongManifest } from "../src/core/types";
import { makeSineWav, wavDurationMs } from "../src/core/wav";
import { convertForGame, ffmpegAvailable } from "../unreal-adapter/src/audio-converter";
import { convertChart } from "../unreal-adapter/src/chart-converter";
import { getProfile } from "../unreal-adapter/src/gesture-mapper";
import { readSong } from "../unreal-adapter/src/package-reader";
import { sampleProject, tempDir } from "./helpers";

const ID = "alpha.song";
let server: LocalIndexServer;
let root: string;
let songs: string;

interface Release {
  audio: Uint8Array;
  entry: IndexSong;
  zipPath: string;
}

/** A release without audio, as shared for copyrighted music; `full` adds the package with audio. */
function release(version: string, opts: { freq?: number; durationMs?: number; lastNoteMs?: number; full?: boolean; previewStartMs?: number } = {}): Release {
  const { project, audio } = sampleProject({ id: ID, version, freq: opts.freq, durationMs: opts.durationMs });
  if (opts.lastNoteMs) project.difficulties[0]!.notes.push({ t: opts.lastNoteMs, lane: 1, type: "tap" } satisfies Note);
  const packages: IndexSong["packages"] = [];
  let zipPath = "";
  for (const variant of opts.full ? (["full", "noaudio"] as const) : (["noaudio"] as const)) {
    const r = exportPackage(project, audio, { includeAudio: variant === "full" });
    server.files.set(`/releases/${r.fileName}`, r.zip);
    zipPath = join(root, r.fileName);
    writeFileSync(zipPath, r.zip);
    packages.push({ variant, url: `${server.baseUrl}/releases/${r.fileName}`, sha256: r.sha256, sizeBytes: r.zip.length });
  }
  const m = project.meta;
  return { audio, zipPath, entry: { id: ID, title: m.title, artist: m.artist, mapper: m.mapper, version, audioSha256: sha256Hex(audio), packages } };
}

const index = (entry: IndexSong): SongIndex => ({ formatVersion: 1, generatedAt: "2026-12-17T12:00:00Z", songs: [entry] });
const manager = (extra: Partial<ConstructorParameters<typeof ModManager>[0]> = {}) => new ModManager({ songsRoot: songs, cacheDir: join(root, "cache"), indexUrl: `${server.baseUrl}/index.json`, ...extra });
const songDir = () => join(songs, ID);
const song = (): SongManifest => JSON.parse(readFileSync(join(songDir(), "song.json"), "utf8"));
const receipt = () => JSON.parse(readFileSync(join(songDir(), ".install.json"), "utf8"));
const listed = async () => (await manager().listInstalled())[0]!;
const audioFiles = () => readdirSync(songDir()).filter((f) => /\.(ogg|mp3|wav)$/.test(f));
const snapshot = () => Object.fromEntries(readdirSync(songDir()).sort().map((f) => [f, sha256Hex(readFileSync(join(songDir(), f)))]));

/** The user's own file of the song: other bytes than the mapper's. */
function ownFile(durationMs: number, name = "moja wersja – Żółć.wav", freq = 300): { path: string; bytes: Uint8Array } {
  const bytes = makeSineWav({ durationMs, freq, sampleRate: 8000 });
  const path = join(root, name);
  writeFileSync(path, bytes);
  return { path, bytes };
}

/** Stands in for the app: measures like a decoder and answers the question with `answer`. */
function asking(answer: boolean | (() => Promise<boolean>) = true) {
  const asked: Array<{ title: string; durationMs: number; expectedMs: number }> = [];
  let measured = 0;
  const other: OtherAudio = {
    measure: async (b) => { measured++; return wavDurationMs(b)!; },
    confirm: async (q) => { asked.push(q); return typeof answer === "function" ? answer() : answer; },
  };
  return { other, asked, measured: () => measured };
}

async function code(p: Promise<unknown>): Promise<CustomSongsError> {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(CustomSongsError);
  return e as CustomSongsError;
}

function assertNoLeftovers() {
  for (const d of [".staging", ".backup", ".tx", ".trash"]) expect(existsSync(join(songs, d)) ? readdirSync(join(songs, d)) : [], d).toEqual([]);
}

beforeEach(async () => {
  server = await new LocalIndexServer().start();
  root = tempDir("mcs-other-");
  songs = join(root, "Gra z odstępem – Żółć", "CustomSongs");
});
afterEach(async () => {
  await server.stop();
});

describe("adding audio to a shared map", () => {
  it("takes the mapper's exact file without measuring or asking, and keeps song.json as shipped", async () => {
    const v1 = release("1.0.0");
    await manager().installFromZipFile(v1.zipPath);
    const shipped = readFileSync(join(songDir(), "song.json"), "utf8");
    const path = join(root, "original.wav");
    writeFileSync(path, v1.audio);
    const a = asking();
    await manager().fillAudio(ID, path, a.other);
    expect([a.measured(), a.asked.length]).toEqual([0, 0]);
    expect(readFileSync(join(songDir(), "song.json"), "utf8")).toBe(shipped);
    expect(receipt().packageAudio).toBeUndefined();
    expect(await listed()).toMatchObject({ valid: true, hasAudio: true, ownership: "managed" });
  });

  it("takes a different file of the same length after the user confirms", async () => {
    const v1 = release("1.0.0");
    await manager().installFromZipFile(v1.zipPath);
    const shipped = song();
    const mine = ownFile(4100);
    const a = asking();
    await manager().fillAudio(ID, mine.path, a.other);

    expect(a.asked).toEqual([{ title: shipped.title, durationMs: 4100, expectedMs: 4000 }]);
    // song.json now describes the user's file, and nothing else in it changed
    expect(song()).toEqual({ ...shipped, audio: { file: "audio.wav", sha256: sha256Hex(mine.bytes), durationMs: 4100 } });
    expect(receipt()).toMatchObject({ source: { kind: "audio-fill", file: mine.path }, hasAudio: true, packageAudio: shipped.audio });
    expect(await listed()).toMatchObject({ valid: true, hasAudio: true, ownership: "managed", problems: [] });
    assertNoLeftovers();
  });

  it("names the file by its real format", async () => {
    await manager().installFromZipFile(release("1.0.0").zipPath);
    const mine = ownFile(4000, "song.MP3");
    await manager().fillAudio(ID, mine.path, asking().other);
    expect(song().audio.file).toBe("audio.mp3");
    expect(audioFiles()).toEqual(["audio.mp3"]);
    expect((await listed()).valid).toBe(true);
  });

  it("refuses a file of another length with both lengths in the message, and asks nothing", async () => {
    await manager().installFromZipFile(release("1.0.0").zipPath);
    const before = snapshot();
    for (const ms of [6001, 1999]) {
      const a = asking();
      const e = await code(manager().fillAudio(ID, ownFile(ms).path, a.other));
      expect(e.code).toBe("E_AUDIO_LENGTH");
      expect(e.message).toContain(formatLength(ms));
      expect(e.message).toContain("0:04.0");
      expect(a.asked).toEqual([]);
    }
    expect(snapshot()).toEqual(before);
    await manager().fillAudio(ID, ownFile(6000).path, asking().other); // exactly 2 s is still fine
    expect(song().audio.durationMs).toBe(6000);
  });

  it("refuses a file that ends before the map does, even when the length is close", async () => {
    await manager().installFromZipFile(release("1.0.0", { lastNoteMs: 3900 }).zipPath);
    const before = snapshot();
    const a = asking();
    const e = await code(manager().fillAudio(ID, ownFile(3899).path, a.other));
    expect(e.code).toBe("E_NOTE_PAST_END");
    expect(e.message).toMatch(/ends at 0:03\.8, but the map goes on/);
    expect(a.asked).toEqual([]);
    expect(snapshot()).toEqual(before);
    await manager().fillAudio(ID, ownFile(3900).path, asking().other); // the last note right at the end fits
    expect((await listed()).valid).toBe(true);
  });

  it("changes nothing when the user says no, when the file is not music, or when no one can be asked", async () => {
    await manager().installFromZipFile(release("1.0.0").zipPath);
    const before = snapshot();
    const mine = ownFile(4000);
    expect((await code(manager().fillAudio(ID, mine.path, asking(false).other))).code).toBe("E_CANCELLED");
    expect((await code(manager().fillAudio(ID, mine.path))).code).toBe("E_AUDIO_HASH");
    expect((await code(manager().fillAudio(ID, ownFile(4000, "notes.txt").path, asking().other))).message).toMatch(/OGG, MP3 or WAV/);
    await expect(manager().fillAudio(ID, mine.path, { ...asking().other, measure: async () => { throw new Error("not music"); } })).rejects.toThrow("not music");
    expect((await code(manager().fillAudio(ID, mine.path, { ...asking().other, measure: async () => NaN }))).message).toMatch(/could not be read/);
    expect(snapshot()).toEqual(before);
    assertNoLeftovers();
  });

  it("does not hold the folder lock while asking, and drops the answer when the song changed meanwhile", async () => {
    await manager().installFromZipFile(release("1.0.0").zipPath);
    const v2 = release("2.0.0", { freq: 700 });
    const a = asking(async () => {
      await manager().installFromZipFile(v2.zipPath); // would wait for the lock forever if it were held
      return true;
    });
    expect((await code(manager().fillAudio(ID, ownFile(4000).path, a.other))).code).toBe("E_AUDIO_HASH");
    expect(song().version).toBe("2.0.0");
    expect((await listed()).hasAudio).toBe(false);
  });

  it("lets the user change their file, compared with the map again, or go back to the exact one", async () => {
    const v1 = release("1.0.0");
    await manager().installFromZipFile(v1.zipPath);
    const shipped = song();
    await manager().fillAudio(ID, ownFile(5900, "first.mp3").path, asking().other);
    // 7.8 s is close to the first file but far from the map
    expect((await code(manager().fillAudio(ID, ownFile(7800).path, asking().other))).code).toBe("E_AUDIO_LENGTH");
    await manager().fillAudio(ID, ownFile(3000, "second.wav").path, asking().other);
    expect(song().audio).toMatchObject({ file: "audio.wav", durationMs: 3000 });
    expect(audioFiles()).toEqual(["audio.wav"]);
    expect(receipt().packageAudio).toEqual(shipped.audio);

    const exact = join(root, "original.wav");
    writeFileSync(exact, v1.audio);
    await manager().fillAudio(ID, exact);
    expect(song()).toEqual(shipped);
    expect(receipt().packageAudio).toBeUndefined();
    expect((await listed()).valid).toBe(true);
  });

  const steps: TxStep[] = ["staged", "journal-swapping", "backup-moved", "new-moved"];
  for (const crashAt of steps) {
    it(`recovers when interrupted at "${crashAt}"`, async () => {
      await manager().installFromZipFile(release("1.0.0").zipPath);
      const before = snapshot();
      const crashing = manager({ onStep: (s) => { if (s === crashAt) throw new Error("crash"); } });
      await expect(crashing.fillAudio(ID, ownFile(4100).path, asking().other)).rejects.toThrow("crash");
      await manager().recover();
      if (crashAt === "new-moved") expect(await listed()).toMatchObject({ valid: true, hasAudio: true, ownership: "managed" });
      else expect(snapshot()).toEqual(before);
      assertNoLeftovers();
    });
  }

  it("does not trust a receipt whose package audio was tampered with", async () => {
    await manager().installFromZipFile(release("1.0.0").zipPath);
    await manager().fillAudio(ID, ownFile(4100).path, asking().other);
    for (const packageAudio of [null, { file: "../evil.wav", sha256: "0".repeat(64), durationMs: 4000 }, { file: "audio.wav", sha256: "x", durationMs: 4000 }, { file: "audio.wav", sha256: "0".repeat(64), durationMs: "4000" }]) {
      writeFileSync(join(songDir(), ".install.json"), JSON.stringify({ ...receipt(), packageAudio }));
      expect((await listed()).ownership).toBe("uncertain");
      expect((await code(manager().fillAudio(ID, ownFile(4000).path, asking().other))).code).toBe("E_INSTALL_CONFLICT");
    }
  });
});

describe("updates, removal and the game pak for a song with the user's own file", () => {
  async function installWithOwnFile(durationMs = 4100, opts: Parameters<typeof release>[1] = {}) {
    const v1 = release("1.0.0", opts);
    await manager().installFromIndex(index(v1.entry), ID, "noaudio");
    const mine = ownFile(durationMs, "mine.mp3");
    await manager().fillAudio(ID, mine.path, asking().other);
    return { v1, mine };
  }

  it("keeps the file when the new map goes with the same recording, without asking again", async () => {
    const { v1, mine } = await installWithOwnFile();
    const v2 = release("2.0.0", { lastNoteMs: 2000 });
    expect(v2.entry.audioSha256).toBe(v1.entry.audioSha256);
    expect(planUpdate(v2.entry, await listed())).toEqual({ version: "2.0.0", variant: "noaudio", audioRequired: false });
    expect((await manager().checkUpdates(index(v2.entry)))[0]?.audioRequired).toBe(false);

    expect(await manager().update(index(v2.entry), ID)).toMatchObject({ version: "2.0.0", hasAudio: true });
    expect(song()).toMatchObject({ version: "2.0.0", audio: { file: "audio.mp3", sha256: sha256Hex(mine.bytes), durationMs: 4100 } });
    expect(readFileSync(join(songDir(), "normal.beatmap.json"), "utf8")).toContain("2000");
    expect(receipt().packageAudio).toMatchObject({ file: "audio.wav", sha256: v1.entry.audioSha256, durationMs: 4000 });
    expect(await listed()).toMatchObject({ valid: true, hasAudio: true, ownership: "managed" });
    expect(audioFiles()).toEqual(["audio.mp3"]);
    // and the next one, and the same package from a ZIP
    const v3 = release("3.0.0");
    expect((await manager().update(index(v3.entry), ID))?.version).toBe("3.0.0");
    await manager().installFromZipFile(v3.zipPath);
    expect(song().audio.sha256).toBe(sha256Hex(mine.bytes));
    assertNoLeftovers();
  });

  it("asks for audio when the new map does not end inside the user's file; the old version stays", async () => {
    await installWithOwnFile(3500);
    const before = snapshot();
    const v2 = release("2.0.0", { lastNoteMs: 3900 });
    expect((await code(manager().update(index(v2.entry), ID))).code).toBe("E_AUDIO_REQUIRED");
    expect(snapshot()).toEqual(before);
    await manager().update(index(v2.entry), ID, { audioPath: ownFile(3950, "longer.wav").path, other: asking().other });
    expect(song()).toMatchObject({ version: "2.0.0", audio: { file: "audio.wav", durationMs: 3950 } });
    expect((await listed()).valid).toBe(true);
  });

  it("asks for audio when the map moved to another recording, and accepts a different file of that one", async () => {
    await installWithOwnFile();
    const before = snapshot();
    const v2 = release("2.0.0", { freq: 700, durationMs: 9000 });
    expect(planUpdate(v2.entry, await listed())?.audioRequired).toBe(true);
    expect((await code(manager().update(index(v2.entry), ID))).code).toBe("E_AUDIO_REQUIRED");

    const pick = (ms: number, answer = true) => { const a = asking(answer); return { a, run: manager().update(index(v2.entry), ID, { audioPath: ownFile(ms, "new.wav").path, other: a.other }) }; };
    expect((await code(pick(4100).run)).code).toBe("E_AUDIO_LENGTH");
    expect((await code(pick(9100, false).run)).code).toBe("E_CANCELLED");
    expect(snapshot()).toEqual(before);

    const ok = pick(9100);
    await ok.run;
    expect(ok.a.asked).toMatchObject([{ durationMs: 9100, expectedMs: 9000 }]);
    expect(song()).toMatchObject({ version: "2.0.0", audio: { file: "audio.wav", durationMs: 9100 } });
    expect(receipt()).toMatchObject({ source: { kind: "index" }, packageAudio: { sha256: v2.entry.audioSha256 } });
    assertNoLeftovers();
  });

  it("goes back to an ordinary song when the update brings the music, or needs exactly the user's file", async () => {
    await installWithOwnFile();
    const v2 = release("2.0.0", { full: true });
    await manager().update(index(v2.entry), ID);
    expect(song().audio).toEqual({ file: "audio.wav", sha256: v2.entry.audioSha256, durationMs: 4000 });
    expect(receipt().packageAudio).toBeUndefined();
    expect(audioFiles()).toEqual(["audio.wav"]);

    await manager().remove(ID);
    const own = release("3.0.0", { freq: 700 }).audio; // what the mapper will switch to
    await manager().installFromZipFile(release("2.1.0").zipPath);
    const path = join(root, "own.wav");
    writeFileSync(path, own);
    await manager().fillAudio(ID, path, asking().other);
    const v3 = release("3.0.0", { freq: 700 });
    expect(planUpdate(v3.entry, await listed())?.audioRequired).toBe(false);
    await manager().update(index(v3.entry), ID);
    expect(receipt().packageAudio).toBeUndefined();
    expect(song()).toMatchObject({ version: "3.0.0", audio: { file: "audio.wav", durationMs: 4000 } });
  });

  it("is removed like any other song", async () => {
    await installWithOwnFile();
    await manager().remove(ID);
    expect(existsSync(songDir())).toBe(false);
    assertNoLeftovers();
  });

  it.skipIf(!ffmpegAvailable())("gives the pak build a chart as long as the user's file", async () => {
    const { mine } = await installWithOwnFile(5500);
    const input = readSong(songDir());
    expect(sha256Hex(input.audio)).toBe(sha256Hex(mine.bytes));
    const { timing, notes } = input.beatmaps.get("hard")!; // taps only: holds are not supported in the game
    const ir = convertChart({ formatVersion: 1, timing, notes }, input.manifest.audio.durationMs, getProfile("maestro-27226664-v2"));
    const ogg = convertForGame(mine.path, join(root, "game.ogg"), ir.leadInSec, 2);
    expect(Math.abs(ir.totalDurationSec - ogg.durationSec)).toBeLessThan(0.1); // the check in pak-builder.ts
  });
});

describe("details", () => {
  it("drops a preview start that lies outside the user's file, and keeps it otherwise", async () => {
    await manager().installFromZipFile(release("1.0.0").zipPath);
    const withPreview = (previewStartMs: number) => writeFileSync(join(songDir(), "song.json"), JSON.stringify({ ...song(), audio: { ...song().audio, previewStartMs, sourceHint: "the album version" } }));
    withPreview(3000);
    await manager().fillAudio(ID, ownFile(2500).path, asking().other);
    expect(song().audio).toMatchObject({ durationMs: 2500, sourceHint: "the album version" });
    expect(song().audio.previewStartMs).toBeUndefined();
    await manager().fillAudio(ID, ownFile(3500).path, asking().other); // the receipt still knows it
    expect(song().audio.previewStartMs).toBe(3000);
  });

  it("formats lengths and checks the length that comes from the renderer", () => {
    expect([0, 3899, 60_000, 222_199, 3_599_999].map(formatLength)).toEqual(["0:00.0", "0:03.8", "1:00.0", "3:42.1", "59:59.9"]);
    expect(arg.audioLength(4000.5)).toBe(4000.5);
    for (const bad of [undefined, "4000", NaN, Infinity, -1, {}]) expect(() => arg.audioLength(bad)).toThrow(/milliseconds/);
  });
});
