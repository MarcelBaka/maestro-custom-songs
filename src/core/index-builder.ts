import { compareSemver } from "./manager/semver";
import type { IndexPackage, IndexSong, SongIndex } from "./types";
import { validateIndex, validatePackageFiles } from "./validate";
import { safeUnzip } from "./zip";

export interface PackageFile {
  fileName: string;
  bytes: Uint8Array;
}

export interface IndexBuildResult {
  index: SongIndex;
  /** Files that were left out, with the reason. */
  skipped: Array<{ fileName: string; reason: string }>;
}

/** Joins the folder URL where the ZIPs will be uploaded (e.g. a GitHub release) with a file name. */
export function packageUrl(baseUrl: string, fileName: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${encodeURIComponent(fileName)}`;
}

/**
 * Builds an index.json (schemas/index.schema.json) from exported song ZIPs, so a mapper can share songs
 * through any static host: upload the ZIPs to `baseUrl`, publish the index, and others add its address in
 * the Mod Manager. Every ZIP is validated with the same rules the manager uses before installing; invalid
 * ones are skipped with a reason. A package with its audio is the "full" variant, one without is "noaudio";
 * both variants of one song must agree on version and audio hash. For several versions of a song only the
 * newest is listed.
 */
export function buildIndex(files: PackageFile[], baseUrl: string, sha256: (d: Uint8Array) => string, now = new Date()): IndexBuildResult {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    throw new Error(`not a valid address: ${baseUrl}`);
  }
  if (base.protocol !== "https:" && !(base.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(base.hostname))) {
    throw new Error("the download address must use https:// (the Mod Manager refuses plain http outside localhost)");
  }

  const skipped: IndexBuildResult["skipped"] = [];
  const byId = new Map<string, { song: IndexSong; files: string[] }>();
  for (const f of files) {
    let entries: Map<string, Uint8Array>;
    try {
      entries = safeUnzip(f.bytes);
    } catch (e) {
      skipped.push({ fileName: f.fileName, reason: `not a valid song ZIP: ${(e as Error).message}` });
      continue;
    }
    const v = validatePackageFiles(entries, sha256, { requireAudio: false });
    if (!v.ok || !v.parsed) {
      skipped.push({ fileName: f.fileName, reason: v.issues.slice(0, 3).map((i) => `${i.path}: ${i.message}`).join("; ") });
      continue;
    }
    const m = v.parsed.manifest;
    const pkg: IndexPackage = { variant: v.parsed.hasAudio ? "full" : "noaudio", url: packageUrl(baseUrl, f.fileName), sha256: sha256(f.bytes), sizeBytes: f.bytes.length };
    const cur = byId.get(m.id);
    if (cur && compareSemver(m.version, cur.song.version) < 0) {
      skipped.push({ fileName: f.fileName, reason: `older than ${m.id} ${cur.song.version}, which is listed` });
      continue;
    }
    if (!cur || compareSemver(m.version, cur.song.version) > 0) {
      if (cur) for (const old of cur.files) skipped.push({ fileName: old, reason: `replaced by the newer ${m.id} ${m.version}` });
      byId.set(m.id, {
        song: { id: m.id, title: m.title, artist: m.artist, mapper: m.mapper, version: m.version, ...(m.tags?.length ? { tags: [...m.tags] } : {}), audioSha256: m.audio.sha256, packages: [pkg] },
        files: [f.fileName],
      });
      continue;
    }
    // same id and version: the other variant of the same release
    if (cur.song.audioSha256 !== m.audio.sha256) {
      skipped.push({ fileName: f.fileName, reason: `audio hash differs from ${cur.files[0]} (same song and version)` });
    } else if (cur.song.packages.some((p) => p.variant === pkg.variant)) {
      skipped.push({ fileName: f.fileName, reason: `a ${pkg.variant} package of ${m.id} ${m.version} is already listed (${cur.files[0]})` });
    } else {
      cur.song.packages.push(pkg);
      cur.files.push(f.fileName);
    }
  }

  const songs = [...byId.values()].map((x) => ({ ...x.song, packages: [...x.song.packages].sort((a, b) => a.variant.localeCompare(b.variant)) })).sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  const index: SongIndex = { formatVersion: 1, generatedAt: now.toISOString(), songs };
  const check = validateIndex(index);
  if (!check.ok) throw new Error(`the generated index does not match the schema: ${check.issues.map((i) => i.message).join("; ")}`);
  return { index, skipped };
}
