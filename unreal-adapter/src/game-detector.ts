/**
 * Read-only fingerprint of a local Maestro install (SPEC §7, UNREAL_INTEGRATION.md stage A).
 * Nothing in the game folder is written, renamed or executed.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { readPakIndex } from "./pak/reader";

export const MAESTRO_STEAM_APP_ID = "2701700";

export interface PakFingerprint {
  name: string;
  size: number;
  sha256?: string;
  version: number;
  encryptedIndex: boolean;
  encryptionKeyGuid: string;
  mountPoint: string;
  entries: number;
  compression: string[];
  encryptedEntries: number;
}

export interface BuildFingerprint {
  installDir: string;
  steamBuildId?: string;
  steamLastUpdated?: string;
  exePath: string;
  exeSize: number;
  exeSha256: string;
  engineMarker?: string;
  paks: PakFingerprint[];
  signatureFiles: string[];
  ioStoreFiles: string[];
  modsFolderExists: boolean;
  modsFolderPaks: string[];
}

export function sha256File(path: string): Promise<string> {
  return new Promise((res, rej) => {
    const h = createHash("sha256");
    createReadStream(path).on("data", (d) => h.update(d)).on("error", rej).on("end", () => res(h.digest("hex")));
  });
}

/** Finds `appmanifest_<id>.acf` next to `steamapps/common/<game>` and reads buildid/LastUpdated. */
export function readSteamManifest(installDir: string): { buildId?: string; lastUpdated?: string } {
  const steamapps = dirname(dirname(installDir));
  const acf = join(steamapps, `appmanifest_${MAESTRO_STEAM_APP_ID}.acf`);
  if (!existsSync(acf)) return {};
  const text = readFileSync(acf, "utf8");
  const get = (k: string) => new RegExp(`"${k}"\\s+"([^"]*)"`).exec(text)?.[1];
  return { buildId: get("buildid"), lastUpdated: get("LastUpdated") };
}

/** Looks for the "++UE4+Release-x.yy" marker inside the executable (streamed, UTF-16 and ASCII). */
export function findEngineMarker(exe: string): string | undefined {
  const data = readFileSync(exe);
  for (const enc of ["utf16le", "latin1"] as const) {
    const needle = Buffer.from("++UE4+Release-", enc);
    const at = data.indexOf(needle);
    if (at >= 0) {
      const tail = data.subarray(at, at + needle.length + 16 * (enc === "utf16le" ? 2 : 1)).toString(enc);
      return /^\+\+UE4\+Release-[0-9.]+/.exec(tail)?.[0];
    }
  }
  return undefined;
}

/** `root` = …/Maestro (Steam folder) or …/Maestro/WindowsNoEditor. */
export function resolveLayout(root: string): { installDir: string; gameDir: string; pakDir: string; exe: string } {
  const wne = existsSync(join(root, "WindowsNoEditor")) ? join(root, "WindowsNoEditor") : root;
  const installDir = basename(wne) === "WindowsNoEditor" ? dirname(wne) : wne;
  const gameDir = join(wne, "Maestro");
  return { installDir, gameDir, pakDir: join(gameDir, "Content", "Paks"), exe: join(gameDir, "Binaries", "Win64", "Maestro-Win64-Shipping.exe") };
}

export async function fingerprintBuild(root: string, opts: { hashPaks?: boolean } = {}): Promise<BuildFingerprint> {
  const { installDir, pakDir, exe } = resolveLayout(root);
  if (!existsSync(exe)) throw new Error(`Maestro executable not found under ${root}`);
  const manifest = readSteamManifest(installDir);
  const all = readdirSync(pakDir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile());
  const rel = (d: { name: string; parentPath?: string; path?: string }) => join((d.parentPath ?? d.path ?? pakDir), d.name);
  const paks: PakFingerprint[] = [];
  for (const d of all.filter((d) => /^pakchunk\d+.*\.pak$/i.test(d.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    const p = rel(d);
    const idx = readPakIndex(p);
    paks.push({
      name: d.name,
      size: statSync(p).size,
      sha256: opts.hashPaks ? await sha256File(p) : undefined,
      version: idx.footer.version,
      encryptedIndex: idx.footer.encryptedIndex,
      encryptionKeyGuid: idx.footer.encryptionKeyGuid,
      mountPoint: idx.mountPoint,
      entries: idx.entries.length,
      compression: [...new Set(idx.entries.map((e) => e.compressionMethod))].sort(),
      encryptedEntries: idx.entries.filter((e) => e.encrypted).length,
    });
  }
  const modsDir = join(pakDir, "~mods");
  return {
    installDir,
    steamBuildId: manifest.buildId,
    steamLastUpdated: manifest.lastUpdated,
    exePath: exe,
    exeSize: statSync(exe).size,
    exeSha256: await sha256File(exe),
    engineMarker: findEngineMarker(exe),
    paks,
    signatureFiles: all.filter((d) => /\.sig$/i.test(d.name)).map((d) => d.name),
    ioStoreFiles: all.filter((d) => /\.(utoc|ucas)$/i.test(d.name)).map((d) => d.name),
    modsFolderExists: existsSync(modsDir),
    modsFolderPaks: existsSync(modsDir) ? readdirSync(modsDir).filter((n) => n.endsWith(".pak")) : [],
  };
}

/**
 * Build profiles the adapter knows. `status` never says "in-game verified" until a real VR test
 * (UNREAL_INTEGRATION.md stage D) has been recorded.
 */
export interface BuildProfile {
  steamBuildId: string;
  exeSha256: string;
  engine: string;
  status: "STATIC_VERIFIED" | "IN_GAME_VERIFIED";
  gestureProfile: string;
  notes: string;
}

export const KNOWN_BUILDS: BuildProfile[] = [
  {
    steamBuildId: "27226664",
    exeSha256: "da03c16110900eff4c988019989555074860487d6ee0ddda64d3d56e9d816839",
    engine: "UE 4.27 (patch unknown: assets are saved unversioned)",
    status: "STATIC_VERIFIED",
    gestureProfile: "maestro-27226664-hypothesis-v1",
    notes: "PAK v11, unencrypted index and entries, Zlib, tagged properties; mounting of extra PAKs not tested in game",
  },
];

export function matchProfile(fp: Pick<BuildFingerprint, "steamBuildId" | "exeSha256">): BuildProfile | undefined {
  return KNOWN_BUILDS.find((b) => b.exeSha256 === fp.exeSha256 && (!fp.steamBuildId || b.steamBuildId === fp.steamBuildId));
}
