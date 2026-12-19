/**
 * Stage E — game installer, Steam detection, song states. Uses a fake Maestro install (no game data)
 * under a path with spaces and Polish characters, so it runs in CI.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../tests/helpers";
import type { BuildProfile } from "../src/game-detector";
import { GameInstaller, GameInstallError, MOD_PAK_NAME } from "../src/game-installer";
import { buildPak } from "../src/pak/writer";
import { songStates } from "../src/song-states";
import { findMaestro, libraryFolders, MAESTRO_LAUNCH_URL, parseVdf } from "../src/steam";
import { collectDiagnostics } from "../src/diagnostics";
import { checkSong } from "../src/song-builder";
import { getProfile } from "../src/gesture-mapper";
import { exportPackage } from "../../src/core/exporter";
import { sha256Hex } from "../../src/core/hash";
import { newProject } from "../../src/core/project";
import { makeSineWav } from "../../src/core/wav";
import { unzipSync } from "fflate";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

interface FakeGame {
  steamRoot: string;
  library: string;
  installDir: string;
  exe: string;
  pakDir: string;
  modsDir: string;
  chunk: string;
  saves: string;
  profile: BuildProfile;
}

/** A fake Steam library with Maestro: exe, one pakchunk, appmanifest, libraryfolders.vdf, saves. */
function fakeGame(root: string, exeContent = "fake maestro exe ++UE4+Release-4.27 build A"): FakeGame {
  const steamRoot = join(root, "Steam główny");
  const library = join(root, "Biblioteka gier Żółć");
  const installDir = join(library, "steamapps", "common", "Maestro");
  const game = join(installDir, "WindowsNoEditor", "Maestro");
  const exe = join(game, "Binaries", "Win64", "Maestro-Win64-Shipping.exe");
  const pakDir = join(game, "Content", "Paks");
  mkdirSync(join(game, "Binaries", "Win64"), { recursive: true });
  mkdirSync(pakDir, { recursive: true });
  mkdirSync(join(steamRoot, "steamapps"), { recursive: true });
  writeFileSync(exe, Buffer.from(exeContent, "utf16le"));
  const chunk = join(pakDir, "pakchunk0-WindowsNoEditor.pak");
  writeFileSync(chunk, buildPak([{ path: "Maestro/Content/LEVEL/Teatro/Other.uasset", data: Buffer.from("official") }], { pakFileName: "pakchunk0-WindowsNoEditor.pak" }));
  writeFileSync(join(library, "steamapps", "appmanifest_2701700.acf"), `"AppState"\n{\n\t"appid"\t\t"2701700"\n\t"installdir"\t\t"Maestro"\n\t"buildid"\t\t"27226664"\n\t"StateFlags"\t\t"4"\n}\n`);
  writeFileSync(join(steamRoot, "steamapps", "libraryfolders.vdf"), `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"${steamRoot.replace(/\\/g, "\\\\")}"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"${library.replace(/\\/g, "\\\\")}"\n\t\t"apps"\n\t\t{\n\t\t\t"2701700"\t\t"1"\n\t\t}\n\t}\n}\n`);
  const saves = join(root, "SaveGames");
  mkdirSync(saves, { recursive: true });
  writeFileSync(join(saves, "Profile.sav"), "save data");
  const profile: BuildProfile = { steamBuildId: "27226664", exeSha256: sha(readFileSync(exe)), engine: "UE 4.27", status: "STATIC_VERIFIED", gestureProfile: "maestro-27226664-v2", notes: "fake" };
  return { steamRoot, library, installDir, exe, pakDir, modsDir: join(pakDir, "~mods"), chunk, saves, profile };
}

function fakePak(dir: string, tag: string): string {
  const p = join(dir, `${tag}.pak`);
  writeFileSync(p, buildPak([{ path: `Maestro/Content/Mods/MaestroCustomSongs/MCS_${tag}/x.uasset`, data: Buffer.from(tag) }], { pakFileName: MOD_PAK_NAME }));
  return p;
}

let root: string;
let g: FakeGame;
let running: boolean;
let validateOk: boolean;
let state: string;

function installer(extra: Partial<ConstructorParameters<typeof GameInstaller>[0]> = {}) {
  return new GameInstaller({
    gameRoot: g.installDir,
    stateDir: state,
    knownBuilds: [g.profile],
    isGameRunning: () => running,
    saveGamesDir: g.saves,
    validate: () => (validateOk ? { ok: true, errors: [] } : { ok: false, errors: ["catalog overlay changed or reordered official entries"] }),
    ...extra,
  });
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "OK";
  } catch (e) {
    return e instanceof GameInstallError ? e.code : `other: ${(e as Error).message}`;
  }
}

beforeEach(() => {
  root = tempDir("mcs-e-");
  g = fakeGame(root);
  running = false;
  validateOk = true;
  state = join(root, "Dane aplikacji ą", "unreal");
});

describe("Steam detection", () => {
  it("parses VDF and finds Maestro in a secondary library with spaces and Polish characters", () => {
    const v = parseVdf(readFileSync(join(g.steamRoot, "steamapps", "libraryfolders.vdf"), "utf8")) as { libraryfolders: Record<string, { path: string }> };
    expect(v.libraryfolders["1"]!.path).toBe(g.library);
    expect(libraryFolders(g.steamRoot)).toEqual([g.steamRoot, g.library]);
    const found = findMaestro([g.steamRoot]);
    expect(found).toEqual([{ library: g.library, installDir: g.installDir, buildId: "27226664", stateFlags: "4" }]);
  });
  it("returns nothing when Steam has no Maestro", () => {
    expect(findMaestro([join(root, "nope")])).toEqual([]);
  });
  it("launches through Steam's own URL", () => {
    expect(MAESTRO_LAUNCH_URL).toBe("steam://rungameid/2701700");
  });
});

describe("status and build recognition", () => {
  it("reports NOT_FOUND, COMPATIBLE_STATIC and INCOMPATIBLE_BUILD", async () => {
    expect((await new GameInstaller({ gameRoot: join(root, "missing"), stateDir: state }).status()).compat).toBe("NOT_FOUND");
    const s = await installer().status();
    expect(s.compat).toBe("COMPATIBLE_STATIC");
    expect(s.fingerprint?.steamBuildId).toBe("27226664");
    expect(s.fingerprint?.engineMarker).toBe("++UE4+Release-4.27");
    expect(s.mod.state).toBe("NOT_INSTALLED");
    expect((await installer({ knownBuilds: [] }).status()).compat).toBe("INCOMPATIBLE_BUILD");
  });
});

describe("install / update / restore / remove", () => {
  it("installs only our pak, keeps a backup, copies saves once and leaves the game's paks untouched", async () => {
    const chunkBefore = sha(readFileSync(g.chunk));
    const p1 = fakePak(root, "one");
    const r = await installer().install(p1, [{ id: "one", title: "One" }]);
    expect(readdirSync(g.modsDir)).toEqual([MOD_PAK_NAME]);
    expect(sha(readFileSync(join(g.modsDir, MOD_PAK_NAME)))).toBe(r.pakSha256);
    expect(existsSync(r.backup)).toBe(true);
    const saveBackups = readdirSync(join(state, "save-backups"));
    expect(saveBackups).toHaveLength(1);
    expect(readFileSync(join(state, "save-backups", saveBackups[0]!, "Profile.sav"), "utf8")).toBe("save data"); // the copy landed in the non-ASCII state folder
    expect(sha(readFileSync(g.chunk))).toBe(chunkBefore);
    const st = await installer().status();
    expect(st.mod.state).toBe("INSTALLED");

    // update + restore previous
    const p2 = fakePak(root, "two");
    const r2 = await installer().install(p2, [{ id: "two", title: "Two" }]);
    expect(readdirSync(join(state, "save-backups"))).toHaveLength(1); // only once
    expect((await installer().status()).backups.map((b) => b.current)).toEqual([true, false]);
    const back = await installer().restore();
    expect(back.pakSha256).toBe(r.pakSha256);
    expect(sha(readFileSync(join(g.modsDir, MOD_PAK_NAME)))).toBe(r.pakSha256);
    expect(r2.pakSha256).not.toBe(r.pakSha256);

    await installer().uninstall();
    expect(existsSync(join(g.modsDir, MOD_PAK_NAME))).toBe(false);
    expect((await installer().status()).mod.state).toBe("NOT_INSTALLED");
    expect(sha(readFileSync(g.chunk))).toBe(chunkBefore);
    expect(await code(installer().uninstall())).toBe("E_NOT_INSTALLED");
  });

  it("refuses while the game is running", async () => {
    running = true;
    expect(await code(installer().install(fakePak(root, "one"), []))).toBe("E_GAME_RUNNING");
    expect(existsSync(join(g.modsDir, MOD_PAK_NAME))).toBe(false);
  });

  it("refuses a pak that fails validation", async () => {
    validateOk = false;
    expect(await code(installer().install(fakePak(root, "one"), []))).toBe("E_PAK_INVALID");
    expect(existsSync(join(g.modsDir, MOD_PAK_NAME))).toBe(false);
  });

  it("never overwrites or removes a foreign file with our name", async () => {
    mkdirSync(g.modsDir, { recursive: true });
    writeFileSync(join(g.modsDir, MOD_PAK_NAME), "someone else's mod");
    expect((await installer().status()).mod.state).toBe("FOREIGN");
    expect(await code(installer().install(fakePak(root, "one"), []))).toBe("E_FOREIGN_PAK");
    expect(await code(installer().uninstall())).toBe("E_FOREIGN_PAK");
    expect(readFileSync(join(g.modsDir, MOD_PAK_NAME), "utf8")).toBe("someone else's mod");
  });

  it("refuses to touch our file after it was modified outside the app", async () => {
    await installer().install(fakePak(root, "one"), []);
    writeFileSync(join(g.modsDir, MOD_PAK_NAME), "tampered");
    expect((await installer().status()).mod.state).toBe("MODIFIED");
    expect(await code(installer().install(fakePak(root, "two"), []))).toBe("E_MODIFIED_PAK");
    expect(await code(installer().uninstall())).toBe("E_MODIFIED_PAK");
  });

  it("detects another mod that overrides the catalog and leaves it alone", async () => {
    mkdirSync(g.modsDir, { recursive: true });
    const other = join(g.modsDir, "SomeoneElse_P.pak");
    const bytes = buildPak([{ path: "Maestro/Content/LEVEL/Teatro/DA_Tracks.uasset", data: Buffer.from("their catalog") }], { pakFileName: "SomeoneElse_P.pak" });
    writeFileSync(other, bytes);
    const st = await installer().status();
    expect(st.conflicts).toEqual([{ pak: join("~mods", "SomeoneElse_P.pak"), kind: "catalog", detail: "also overrides /Game/LEVEL/Teatro/DA_Tracks" }]);
    expect(await code(installer().install(fakePak(root, "one"), []))).toBe("E_MOD_CONFLICT");
    expect(sha(readFileSync(other))).toBe(sha(bytes));
    // an unreadable foreign pak is reported, not treated as ours
    writeFileSync(join(g.modsDir, "Broken_P.pak"), "not a pak");
    expect((await installer().status()).conflicts.some((c) => c.kind === "unreadable")).toBe(true);
  });

  for (const step of ["copied", "journal-swapping", "swapped"] as const) {
    it(`an install interrupted after "${step}" recovers to a consistent state`, async () => {
      const r1 = await installer().install(fakePak(root, "one"), [{ id: "one", title: "One" }]);
      const p2 = fakePak(root, "two");
      const crashing = installer({ onStep: (s) => { if (s === step) throw new Error(`crash after ${s}`); } });
      await expect(crashing.install(p2, [{ id: "two", title: "Two" }])).rejects.toThrow(/crash/);
      expect(await installer().recover()).toBe(step === "swapped" ? "committed" : "rolled-back");
      const st = await installer().status();
      expect(st.mod.state).toBe("INSTALLED");
      const expected = step === "swapped" ? sha(readFileSync(p2)) : r1.pakSha256;
      expect(st.mod.sha256).toBe(expected);
      expect(readdirSync(g.modsDir)).toEqual([MOD_PAK_NAME]); // no temp file left in the game folder
    });
  }

  it("repair reinstalls our pak from its backup when it was deleted", async () => {
    const r = await installer().install(fakePak(root, "one"), [{ id: "one", title: "One" }]);
    const { rmSync } = await import("node:fs");
    rmSync(join(g.modsDir, MOD_PAK_NAME));
    expect((await installer().status()).mod.state).toBe("MISSING");
    expect((await installer().repair()).action).toMatch(/reinstalled/);
    expect(sha(readFileSync(join(g.modsDir, MOD_PAK_NAME)))).toBe(r.pakSha256);
  });

  it("a Steam update of the game marks the mod stale and blocks installing until re-verified", async () => {
    await installer().install(fakePak(root, "one"), []);
    writeFileSync(g.exe, Buffer.from("fake maestro exe ++UE4+Release-4.27 build B (updated by Steam)", "utf16le"));
    const st = await installer().status();
    expect(st.compat).toBe("INCOMPATIBLE_BUILD");
    expect(st.mod.state).toBe("INSTALLED_STALE");
    expect(await code(installer().install(fakePak(root, "two"), []))).toBe("E_INCOMPATIBLE_BUILD");
    await installer().uninstall(); // removing the stale mod is always possible
    expect(existsSync(join(g.modsDir, MOD_PAK_NAME))).toBe(false);
  });

  it("keeps a bounded number of backups", async () => {
    for (const t of ["a1", "a2", "a3", "a4"]) await installer({ keepBackups: 2 }).install(fakePak(root, t), []);
    expect((await installer().status()).backups).toHaveLength(2);
  });

  it("logs operations and collects a diagnostics bundle", async () => {
    await installer().install(fakePak(root, "one"), [{ id: "one", title: "One" }]);
    const inst = installer();
    const d = await collectDiagnostics(inst, { gameSavedDir: null });
    expect(d.modsFolder.map((m) => m.name)).toEqual([MOD_PAK_NAME]);
    expect((d.status as { mod: { state: string } }).mod.state).toBe("INSTALLED");
    expect(d.log.some((e) => (e as { event: string }).event === "installed custom songs pak")).toBe(true);
  });
});

describe("song states and pre-build checks", () => {
  const base = (id: string, extra: Partial<{ valid: boolean; hasAudio: boolean; problems: string[]; version: string }> = {}) => ({ id, title: id, version: "1.0.0", valid: true, hasAudio: true, problems: [], ...extra });
  it("derives per-song state from validity, audio, enablement, last build and the installed pak", () => {
    const last = { ok: true, pakSha256: "aa", songs: [{ id: "a", version: "1.0.0" }, { id: "b", version: "1.0.0" }], checks: [{ id: "a", ok: true }, { id: "b", ok: true }, { id: "h", ok: false, reason: "1 hold note(s)" }] };
    const rows = songStates([base("a"), base("b", { version: "1.1.0" }), base("c", { hasAudio: false }), base("d", { valid: false, problems: ["E_SCHEMA"] }), base("e"), base("h")], { disabled: ["e"], pending: false, lastBuild: last, deployedSha: "aa" });
    expect(rows.map((r) => [r.id, r.state])).toEqual([["a", "DEPLOYED"], ["b", "PENDING_BUILD"], ["c", "NEEDS_AUDIO"], ["d", "NOT_SUPPORTED"], ["e", "DISABLED"], ["h", "NOT_SUPPORTED"]]);
    expect(songStates([base("a")], { disabled: [], pending: false, lastBuild: last })[0]!.state).toBe("BUILT");
    expect(songStates([base("a")], { disabled: [], pending: true, lastBuild: last, deployedSha: "aa" })[0]!.state).toBe("PENDING_BUILD");
    expect(songStates([base("a")], { disabled: [], pending: false, lastBuild: { ...last, ok: false, error: "boom" } })[0]!.state).toBe("BUILD_FAILED");
  });

  function songDir(id: string, notes: Array<{ t: number; lane: number; type: "tap" | "hold"; durationMs?: number }>, includeAudio = true) {
    const audio = makeSineWav({ durationMs: 3000, sampleRate: 8000 });
    const p = newProject();
    p.meta = { id, title: id, artist: "a", mapper: "m", version: "1.0.0" };
    p.audio = { path: "audio.wav", durationMs: 3000, sha256: sha256Hex(audio) };
    p.difficulties = [{ id: "easy", name: "Easy", level: 1, notes }];
    const dir = join(root, "songs", id);
    mkdirSync(dir, { recursive: true });
    for (const [n, d] of Object.entries(unzipSync(exportPackage(p, audio, { includeAudio }).zip))) writeFileSync(join(dir, n), d);
    return { id, dir };
  }

  it("checks each song before building: unsupported holds, missing audio and damaged packages are reported per song", () => {
    const P = getProfile("maestro-27226664-v2");
    expect(checkSong(songDir("ok_song", [{ t: 500, lane: 0, type: "tap" }]), P)).toEqual({ id: "ok_song", ok: true });
    expect(checkSong(songDir("hold_song", [{ t: 500, lane: 0, type: "hold", durationMs: 200 }]), P).reason).toMatch(/hold is not supported/);
    expect(checkSong(songDir("noaudio", [{ t: 500, lane: 0, type: "tap" }], false), P).reason).toMatch(/not valid for building/);
    const broken = songDir("broken", [{ t: 500, lane: 0, type: "tap" }]);
    writeFileSync(join(broken.dir, "song.json"), "{ broken");
    expect(checkSong(broken, P).ok).toBe(false);
  });
});

afterEach(() => undefined);
