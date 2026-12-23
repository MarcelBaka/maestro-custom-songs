/**
 * Offline validation of a built pak before anyone puts it into the game folder
 * (UNREAL_INTEGRATION.md stage C). Re-opens the archive with the reader verified on the game's own
 * paks and checks paths, the reference graph, the charts and the audio.
 */
import { parseOggVorbis } from "./audio-converter";
import { BASE_CATALOG } from "./catalog-probe";
import { MOD_ROOT, NUMBERED_NAME } from "./asset-generator";
import { GameAssets, packageOf, toGamePath } from "./game-assets";
import { gameReferences } from "./asset-generator";
import { parsePackage, type PackageModel } from "./pak/package";
import type { Property } from "./pak/properties";
import { readPakFile, readPakIndex } from "./pak/reader";
import { CUE_TARGET_NAMES, type GestureProfile } from "./gesture-mapper";
import { parseTextureTail } from "./texture-generator";

export interface ValidationReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
  files: number;
  packages: number;
  tracks: string[];
}

/** Circles on a group of musicians rather than on one kind. */
const FAMILY_CUES = new Set(["Tutti", "Strings", "Violins", "Woodwinds", "Brass", "Choir_Tutti"]);

const prop = (ps: Property[], n: string) => ps.find((p) => p.name === n)?.value;

/** `expectedTracks` (optional) must equal the tracks the overlay appends; every appended track must be in the pak either way. */
export function validatePak(pakFile: string, game: GameAssets, profile: GestureProfile, expectedTracks?: string[]): ValidationReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const idx = readPakIndex(pakFile);
  if (idx.footer.version !== 11) errors.push(`pak version ${idx.footer.version}, expected 11`);
  if (idx.mountPoint !== "../../../") errors.push(`mount point ${idx.mountPoint}`);
  if (idx.footer.encryptedIndex || idx.entries.some((e) => e.encrypted)) errors.push("pak contains encrypted data");

  // paths
  const seen = new Set<string>();
  const byGamePath = new Map<string, Buffer>();
  for (const e of idx.entries) {
    const gp = toGamePath(idx.mountPoint, e.path);
    if (e.path.split("/").some((s) => s === ".." || s === "") || /\\/.test(e.path)) errors.push(`unsafe path ${e.path}`);
    if (seen.has(gp.toLowerCase())) errors.push(`duplicate path (case-insensitive) ${gp}`);
    seen.add(gp.toLowerCase());
    const allowed = gp.startsWith(`${MOD_ROOT}/`) || gp.toLowerCase().startsWith(BASE_CATALOG.toLowerCase() + ".");
    if (!allowed) errors.push(`pak touches a path outside the mod root and the catalog overlay: ${gp}`);
    byGamePath.set(gp, readPakFile(idx, e));
  }

  // packages
  const packages = new Map<string, PackageModel>();
  for (const gp of byGamePath.keys()) {
    if (!gp.endsWith(".uasset")) continue;
    const pkg = gp.slice(0, -".uasset".length);
    const uexp = byGamePath.get(`${pkg}.uexp`);
    if (!uexp) { errors.push(`${pkg}: .uexp missing`); continue; }
    try {
      packages.set(pkg, parsePackage(byGamePath.get(gp)!, uexp));
    } catch (e) {
      errors.push(`${pkg}: does not parse (${(e as Error).message})`);
    }
  }
  const exists = (pkg: string) => packages.has(pkg) || !!game.find(`${pkg}.uasset`);

  // reference graph
  for (const [pkg, m] of packages) {
    for (const r of gameReferences(m)) if (!exists(r)) errors.push(`${pkg} references missing asset ${r}`);
    // an imported object must exist under that exact name in the package it is imported from
    for (const i of m.imports) {
      const from = i.outerIndex < 0 ? m.imports[-i.outerIndex - 1] : undefined;
      const target = from?.className === "Package" ? packages.get(from.objectName) : undefined;
      if (target && !target.exports.some((e) => e.objectName === i.objectName)) errors.push(`${pkg} imports ${i.objectName}, which is not in ${from!.objectName}`);
    }
    if (pkg.startsWith(`${MOD_ROOT}/`) && NUMBERED_NAME.test(pkg)) errors.push(`${pkg}: the name ends in a number, which the game cannot look up`);
  }

  // catalog overlay keeps the original entries
  const cat = packages.get(BASE_CATALOG);
  const tracks: string[] = [];
  if (!cat) errors.push("catalog overlay missing");
  else {
    const orig = game.loadPackage(BASE_CATALOG);
    const listOf = (m: PackageModel) => {
      const d = m.exports[0]!.data;
      const v = "properties" in d ? prop(d.properties, "TrackAssets") : undefined;
      return v?.kind === "array" ? v.items.map((i) => (i.kind === "softObject" ? i.assetPath : "")) : [];
    };
    const before = listOf(orig);
    const after = listOf(cat);
    if (JSON.stringify(after.slice(0, before.length)) !== JSON.stringify(before)) errors.push("catalog overlay changed or reordered official entries");
    tracks.push(...after.slice(before.length));
    if (!tracks.length) errors.push("catalog overlay adds no tracks");
    if (expectedTracks && JSON.stringify(tracks) !== JSON.stringify(expectedTracks)) errors.push(`catalog adds ${JSON.stringify(tracks)}, expected ${JSON.stringify(expectedTracks)}`);
    for (const t of tracks) if (!packages.has(packageOf(t))) errors.push(`catalog entry ${t} is not in the pak`);
  }

  // charts
  const tokenSet = new Set(Object.keys(profile.tokenNames).map(Number));
  for (const [pkg, m] of packages) {
    const cls = m.exports[0]!.classIndex < 0 ? m.imports[-m.exports[0]!.classIndex - 1]!.objectName : "";
    const d = m.exports[0]!.data;
    if (!("properties" in d)) continue;
    if (cls === "ScoreAsset") {
      const beats = prop(d.properties, "Beats");
      const sb = prop(d.properties, "ScoreBeats");
      const skip = prop(d.properties, "NumInitialBeatsToSkip");
      const hs = prop(d.properties, "HashSignature");
      const b = beats?.kind === "array" ? beats.items.map((i) => (i.kind === "float" ? i.value : NaN)) : [];
      if (!b.length) errors.push(`${pkg}: no beats`);
      for (let i = 1; i < b.length; i++) if (!(b[i]! > b[i - 1]!)) { errors.push(`${pkg}: Beats not strictly increasing at ${i}`); break; }
      const skipN = skip?.kind === "int" ? skip.value : -1;
      if (sb?.kind === "array") for (const it of sb.items) {
        if (it.kind !== "struct") continue;
        const bi = prop(it.fields, "BeatIndex");
        const tok = prop(it.fields, "Tokens");
        const index = bi?.kind === "int" ? bi.value : -1;
        if (index < skipN || index >= b.length) errors.push(`${pkg}: ScoreBeat index ${index} outside [${skipN}, ${b.length})`);
        if (tok?.kind !== "array" || !tok.items.length || tok.items.length > profile.maxTokensPerBeat) errors.push(`${pkg}: ScoreBeat ${index} has ${tok?.kind === "array" ? tok.items.length : "no"} tokens`);
        else for (const t of tok.items) if (t.kind !== "byte" || !tokenSet.has(t.value)) errors.push(`${pkg}: token ${JSON.stringify(t)} not in profile`);
      }
      // optional game elements: spans inside the beat grid, known dynamics, section names of this build
      const sec = new RegExp(`^(${profile.vrSectionPrefix}(${Object.keys(profile.flatSide).join("|")})|${profile.flatSectionPrefix}(${[...new Set(Object.values(profile.flatSide))].join("|")}))$`);
      const dynNames = new Set(Object.values(profile.dynamicsEnum));
      const sd = prop(d.properties, "ScoreDynamics");
      if (sd?.kind === "array") for (const it of sd.items) {
        if (it.kind !== "struct") continue;
        const ty = prop(it.fields, "DynamicsType"), ins = prop(it.fields, "Instrument"), b0 = prop(it.fields, "BeatIndexBegin"), b1 = prop(it.fields, "BeatIndexEnd");
        const begin = b0?.kind === "int" ? b0.value : -1, end = b1?.kind === "int" ? b1.value : -1;
        if (ty?.kind !== "enum" || !dynNames.has(ty.value)) errors.push(`${pkg}: unknown dynamics ${JSON.stringify(ty)}`);
        if (ins?.kind !== "name" || !sec.test(ins.value)) errors.push(`${pkg}: dynamics on unknown section ${JSON.stringify(ins)}`);
        if (begin < 0 || end < begin || end >= b.length) errors.push(`${pkg}: dynamics span ${begin}–${end} outside [0, ${b.length})`);
      }
      const cueNames = new Set<string>([...Object.values(profile.cueInstruments), ...Object.values(CUE_TARGET_NAMES)]);
      const sc = prop(d.properties, "ScoreCues");
      let lastCue = -1;
      if (sc?.kind === "array") for (const it of sc.items) {
        if (it.kind !== "struct") continue;
        const ins = prop(it.fields, "Instrument"), bi = prop(it.fields, "BeatIndex");
        const at = bi?.kind === "int" ? bi.value : -1;
        if (ins?.kind !== "name" || !cueNames.has(ins.value)) errors.push(`${pkg}: cue for unknown instrument ${JSON.stringify(ins)}`);
        if (at < skipN || at >= b.length) errors.push(`${pkg}: cue at beat ${at} outside [${skipN}, ${b.length})`);
        if (at <= lastCue) errors.push(`${pkg}: cues not in order at beat ${at}`);
        lastCue = at;
      }
      const si = prop(d.properties, "ScoreInstruments");
      if (si?.kind === "array") for (const it of si.items) {
        if (it.kind !== "struct") continue;
        const ins = prop(it.fields, "Instrument"), b0 = prop(it.fields, "BeatIndexBegin");
        const begin = b0?.kind === "int" ? b0.value : -1;
        if (ins?.kind !== "name" || !sec.test(ins.value)) errors.push(`${pkg}: unknown section ${JSON.stringify(ins)}`);
        if (begin < 0 || begin >= b.length) errors.push(`${pkg}: section change at beat ${begin} outside [0, ${b.length})`);
      }
      if (hs?.kind !== "str" || !/^[0-9a-f]{32}$/.test(hs.value)) errors.push(`${pkg}: HashSignature missing`);
    }
    if (cls === "MaestroMapAsset") {
      // a circle for one kind of musician needs that musician on this song's stage
      const load = (n: string) => {
        const v = prop(d.properties, n);
        const p = v?.kind === "softObject" ? packageOf(v.assetPath) : "";
        const x = p ? (packages.get(p) ?? (game.find(`${p}.uasset`) ? game.loadPackage(p) : undefined))?.exports[0]?.data : undefined;
        return x && "properties" in x ? x.properties : [];
      };
      const musicians = prop(load("OrchestraScore"), "MusiciansScoreAssets");
      const onStage = new Set(musicians?.kind === "map" ? musicians.entries.map(([k]) => (k.kind === "name" ? k.value : "")) : []);
      for (const s of onStage.size ? ["Score", "FlatScreenScore"] : []) {
        const cues = prop(load(s), "ScoreCues");
        for (const c of cues?.kind === "array" ? cues.items : []) {
          const i = c.kind === "struct" ? prop(c.fields, "Instrument") : undefined;
          if (i?.kind === "name" && !FAMILY_CUES.has(i.value) && !onStage.has(i.value)) { errors.push(`${pkg}: ${s} has a circle on ${i.value}, who is not on the stage`); break; }
        }
      }
      for (const tag of ["LeaderboardTag", "AchievementTag_FiveStars"]) {
        const v = prop(d.properties, tag);
        const name = v?.kind === "struct" ? prop(v.fields, "TagName") : undefined;
        if (name?.kind !== "name" || name.value !== "None") errors.push(`${pkg}: ${tag} must be empty for custom songs`);
      }
    }
    if (cls === "Texture2D") {
      try {
        const t = parseTextureTail(d.tail);
        const uasset = byGamePath.get(`${pkg}.uasset`)!;
        const uexp = byGamePath.get(`${pkg}.uexp`)!;
        const tailStartInUexp = uexp.length - 4 - d.tail.length;
        const pfLen = d.tail.readInt32LE(40);
        const payloadInTail = 40 + 4 + pfLen + 4 + 4 + 4 + 4 + 4 + 4 + 8;
        const mipOffset = Number(d.tail.readBigInt64LE(payloadInTail - 8));
        const skip = Number(d.tail.readBigInt64LE(20));
        if (mipOffset !== uasset.length + tailStartInUexp + payloadInTail) errors.push(`${pkg}: mip data offset is wrong`);
        if (skip !== uasset.length + tailStartInUexp + d.tail.length - 8) errors.push(`${pkg}: SkipOffset is wrong`);
        if (t.pixelFormat !== "PF_B8G8R8A8" || t.data.length !== t.width * t.height * 4) errors.push(`${pkg}: unexpected texture format`);
      } catch (e) {
        errors.push(`${pkg}: texture does not parse (${(e as Error).message})`);
      }
    }
    if (cls === "SoundWave") {
      const tail = d.tail;
      const at = tail.indexOf(Buffer.from("OggS"));
      if (at < 0) errors.push(`${pkg}: no Ogg payload`);
      else {
        const len = tail.readUInt32LE(at - 16);
        const info = parseOggVorbis(tail.subarray(at, at + len));
        const nc = prop(d.properties, "NumChannels"), sr = prop(d.properties, "SampleRate"), ts = prop(d.properties, "TotalSamples"), du = prop(d.properties, "Duration");
        if (nc?.kind !== "int" || nc.value !== info.channels) errors.push(`${pkg}: NumChannels ≠ Ogg channels`);
        if (sr?.kind !== "int" || sr.value !== info.sampleRate) errors.push(`${pkg}: SampleRate ≠ Ogg rate`);
        if (ts?.kind !== "float" || Math.abs(ts.value - info.totalSamples) > 1) errors.push(`${pkg}: TotalSamples ≠ Ogg samples`);
        if (du?.kind !== "float" || Math.abs(du.value - info.durationSec) > 0.01) errors.push(`${pkg}: Duration ≠ Ogg duration`);
        // bulk offset must point at the payload inside the combined uasset+uexp
        const uasset = byGamePath.get(`${pkg}.uasset`)!;
        const off = Number(tail.readBigInt64LE(at - 8));
        const uexp = byGamePath.get(`${pkg}.uexp`)!;
        if (uexp.toString("latin1", off - uasset.length, off - uasset.length + 4) !== "OggS") errors.push(`${pkg}: bulk data offset does not point at the Ogg payload`);
      }
    }
  }
  if (!errors.length && profile.status !== "verified-in-game") warnings.push(`gesture profile ${profile.id} is ${profile.status} — verify gestures in VR`);
  warnings.push("NOT_TESTED_IN_GAME: mounting, menu entry, audio and gameplay are unverified until the VR test");
  return { ok: errors.length === 0, errors, warnings, files: idx.entries.length, packages: packages.size, tracks };
}
