/**
 * Read-only view of the game's /Game/... content across all pakchunk files, honouring each pak's
 * mount point. Used for probing and as the source of local templates; nothing is written back.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { parsePackage, type PackageModel } from "./pak/package";
import { readPakFile, readPakIndex, type PakEntry, type PakIndex } from "./pak/reader";

export interface LocatedFile {
  pak: PakIndex;
  entry: PakEntry;
}

/** "../../../Maestro/Content/DLC/X/" + "SCORES/a.uasset" → "/Game/DLC/X/SCORES/a.uasset" (non-Content paths keep their prefix). */
export function toGamePath(mountPoint: string, entryPath: string): string {
  const full = (mountPoint.replace(/^(\.\.\/)+/, "") + entryPath).replace(/\\/g, "/");
  const m = /^Maestro\/Content\/(.*)$/.exec(full);
  return m ? `/Game/${m[1]}` : `/${full}`;
}

/** "/Game/LEVEL/Teatro/DA_Tracks" → path inside a pak mounted at "../../../". */
export function toPakPath(gamePath: string, ext: string): string {
  const m = /^\/Game\/(.*)$/.exec(gamePath);
  if (!m) throw new Error(`not a /Game path: ${gamePath}`);
  return `Maestro/Content/${m[1]}${ext}`;
}

export class GameAssets {
  readonly paks: PakIndex[];
  private readonly files = new Map<string, LocatedFile>();

  constructor(pakDir: string) {
    this.paks = readdirSync(pakDir)
      .filter((n) => /^pakchunk\d+.*\.pak$/i.test(n))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .map((n) => readPakIndex(join(pakDir, n)));
    // later chunks win, like the engine's mount order for equal priority
    for (const pak of this.paks) for (const entry of pak.entries) this.files.set(toGamePath(pak.mountPoint, entry.path).toLowerCase(), { pak, entry });
  }

  /** All /Game paths (with extension) that match a predicate. */
  list(filter: (gamePath: string) => boolean): string[] {
    const out: string[] = [];
    for (const pak of this.paks) for (const e of pak.entries) {
      const p = toGamePath(pak.mountPoint, e.path);
      if (filter(p)) out.push(p);
    }
    return out;
  }

  find(gamePathWithExt: string): LocatedFile | undefined {
    return this.files.get(gamePathWithExt.toLowerCase());
  }

  read(gamePathWithExt: string): Buffer {
    const f = this.find(gamePathWithExt);
    if (!f) throw new Error(`not in game paks: ${gamePathWithExt}`);
    return readPakFile(f.pak, f.entry);
  }

  /** Loads "/Game/A/B" (no extension) as a package model. */
  loadPackage(gamePath: string): PackageModel {
    if (this.find(`${gamePath}.ubulk`)) throw new Error(`${gamePath} has a .ubulk companion (not supported as a template)`);
    return parsePackage(this.read(`${gamePath}.uasset`), this.read(`${gamePath}.uexp`));
  }
}

/** "/Game/X/Y.Y" → "/Game/X/Y" */
export function packageOf(objectPath: string): string {
  return objectPath.replace(/\.[^/.]+$/, "");
}
