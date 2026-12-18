/**
 * Finds Maestro through Steam's own records: the Steam path (registry or default folders), every
 * library in libraryfolders.vdf, and appmanifest_2701700.acf. Read-only.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MAESTRO_STEAM_APP_ID } from "./game-detector";

export interface SteamGame {
  library: string;
  installDir: string;
  buildId?: string;
  stateFlags?: string;
}

/** Minimal VDF (KeyValues text) parser: quoted keys/values and nested braces. */
export function parseVdf(text: string): Record<string, unknown> {
  const tokens = [...text.matchAll(/"((?:[^"\\]|\\.)*)"|([{}])/g)].map((m) => (m[2] ? m[2] : m[1]!.replace(/\\\\/g, "\\").replace(/\\"/g, '"')));
  let i = 0;
  const obj = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    while (i < tokens.length) {
      const k = tokens[i++]!;
      if (k === "}") return out;
      const v = tokens[i++];
      if (v === "{") out[k] = obj();
      else if (v !== undefined) out[k] = v;
    }
    return out;
  };
  return obj();
}

export function steamRootCandidates(): string[] {
  const out: string[] = [];
  if (process.platform === "win32") {
    for (const key of ["HKCU\\Software\\Valve\\Steam", "HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam"]) {
      try {
        const r = execFileSync("reg", ["query", key, "/v", key.startsWith("HKCU") ? "SteamPath" : "InstallPath"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
        const m = /REG_SZ\s+(.+)\s*$/m.exec(r);
        if (m) out.push(m[1]!.trim().replace(/\//g, "\\"));
      } catch {
        /* not set */
      }
    }
    out.push("C:\\Program Files (x86)\\Steam", "C:\\Program Files\\Steam");
  } else {
    const home = process.env.HOME ?? "";
    out.push(join(home, ".steam", "steam"), join(home, ".local", "share", "Steam"));
  }
  return [...new Set(out.map((p) => p.toLowerCase()))].map((l) => out.find((p) => p.toLowerCase() === l)!);
}

export function libraryFolders(steamRoot: string): string[] {
  const vdf = join(steamRoot, "steamapps", "libraryfolders.vdf");
  const libs = [steamRoot];
  if (existsSync(vdf)) {
    const root = parseVdf(readFileSync(vdf, "utf8"));
    const lf = (root.libraryfolders ?? root.LibraryFolders) as Record<string, unknown> | undefined;
    for (const v of Object.values(lf ?? {})) {
      if (typeof v === "string" && /[\\/]/.test(v)) libs.push(v);
      else if (v && typeof v === "object") {
        const path = (v as Record<string, unknown>).path;
        if (typeof path === "string") libs.push(path);
      }
    }
  }
  return [...new Map(libs.map((l) => [l.toLowerCase(), l])).values()];
}

export function findMaestro(steamRoots = steamRootCandidates()): SteamGame[] {
  const found: SteamGame[] = [];
  for (const root of steamRoots) {
    if (!existsSync(root)) continue;
    for (const lib of libraryFolders(root)) {
      const acf = join(lib, "steamapps", `appmanifest_${MAESTRO_STEAM_APP_ID}.acf`);
      if (!existsSync(acf)) continue;
      const st = (parseVdf(readFileSync(acf, "utf8")).AppState ?? {}) as Record<string, string>;
      const installDir = join(lib, "steamapps", "common", st.installdir ?? "Maestro");
      if (existsSync(installDir) && !found.some((f) => f.installDir.toLowerCase() === installDir.toLowerCase())) {
        found.push({ library: lib, installDir, buildId: st.buildid, stateFlags: st.StateFlags });
      }
    }
  }
  return found;
}

/** Steam's own launch URL (uses the normal Steam path, no direct exe start). */
export const MAESTRO_LAUNCH_URL = `steam://rungameid/${MAESTRO_STEAM_APP_ID}`;
