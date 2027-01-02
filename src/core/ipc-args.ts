import { assertAllowedUrl, SONG_ID_RE } from "./manager/modManager";
import { parseEnsemble, type EnsembleId } from "./ensemble";
import { parseProject, type ProjectFile } from "./project";

/**
 * Run-time checks for values that cross the IPC boundary. TypeScript types end at the preload bridge: the
 * main process must not trust the shape of anything the renderer sends.
 */
export class IpcArgError extends Error {
  constructor(message: string) {
    super(`invalid request: ${message}`);
    this.name = "IpcArgError";
  }
}

export function str(v: unknown, name: string, max = 4096): string {
  if (typeof v !== "string" || v.length > max) throw new IpcArgError(`${name} must be a string of at most ${max} characters`);
  return v;
}

export function optStr(v: unknown, name: string, max = 4096): string | null {
  return v === null || v === undefined ? null : str(v, name, max);
}

export function bool(v: unknown, name: string): boolean {
  if (typeof v !== "boolean") throw new IpcArgError(`${name} must be true or false`);
  return v;
}

/** The length of a decoded audio file in ms. */
export function audioLength(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new IpcArgError("audio length must be a number of milliseconds");
  return v;
}

export function oneOf<T extends string>(v: unknown, name: string, allowed: readonly T[]): T {
  if (typeof v !== "string" || !(allowed as readonly string[]).includes(v)) throw new IpcArgError(`${name} must be one of ${allowed.join(", ")}`);
  return v as T;
}

export function songId(v: unknown): string {
  const id = str(v, "song id", 64);
  if (!SONG_ID_RE.test(id)) throw new IpcArgError(`not a valid song id: ${id}`);
  return id;
}

/** A project as the editor holds it (same checks as opening a .mcsproj). */
export function project(v: unknown): ProjectFile {
  if (!v || typeof v !== "object") throw new IpcArgError("project must be an object");
  try {
    return parseProject(JSON.stringify(v));
  } catch (e) {
    throw new IpcArgError((e as Error).message);
  }
}

/** The index address the user typed: empty, or https:// (http:// only on this computer). */
export function indexUrl(v: unknown): string {
  const url = str(v, "index address", 2048).trim();
  if (url === "") return url;
  try {
    assertAllowedUrl(url);
  } catch (e) {
    throw new IpcArgError((e as Error).message);
  }
  return url;
}

/** Who performs a song (game:setEnsemble). */
export function ensemble(v: unknown): EnsembleId {
  const e = parseEnsemble(v);
  if (!e) throw new IpcArgError("not a valid choice of performers");
  return e;
}

/** game:setOptions — only these two fields; anything else (folders, song lists) is not settable from the UI. */
export function gameOptions(v: unknown): { autoRebuild?: boolean; orchestraMode?: "reference" | "copy" | "idle" } {
  if (!v || typeof v !== "object") throw new IpcArgError("options must be an object");
  const o = v as Record<string, unknown>;
  const extra = Object.keys(o).filter((k) => k !== "autoRebuild" && k !== "orchestraMode");
  if (extra.length) throw new IpcArgError(`unknown option ${extra.join(", ")}`);
  const out: { autoRebuild?: boolean; orchestraMode?: "reference" | "copy" | "idle" } = {};
  if (o.autoRebuild !== undefined) out.autoRebuild = bool(o.autoRebuild, "autoRebuild");
  if (o.orchestraMode !== undefined) out.orchestraMode = oneOf(o.orchestraMode, "orchestraMode", ["reference", "copy", "idle"] as const);
  return out;
}
