/**
 * Generates the cooked assets for one custom song from local game templates (the user's own install).
 * New assets live under /Game/Mods/MaestroCustomSongs/<asset>/; nothing official is replaced except the
 * catalog overlay built in catalog-builder.ts. Generated data (beats, gestures, audio, texts) is the
 * song's own; game assets that are only *referenced* (orchestra, venue, textures, loudness) stay in the
 * game's paks.
 */
import { createHash } from "node:crypto";
import type { ChartIR } from "./chart-converter";
import { cueTarget, DEFAULT_ENSEMBLE, type EnsembleId } from "../../src/core/ensemble";
import { filterMusicians, filterSeats, stageSource } from "./ensembles";
import { CUE_TARGET_NAMES, getProfile, type GestureProfile } from "./gesture-mapper";
import { GameAssets, packageOf, toPakPath } from "./game-assets";
import { serializePackage, type PackageModel } from "./pak/package";
import type { Property, PropValue } from "./pak/properties";
import type { OggInfo } from "./audio-converter";
import { imageToBgra, proceduralCover, serializeTexture, textureFromTemplate } from "./texture-generator";

/** reference: use the template's orchestra score; copy: own asset with the template's musician scores; idle: own asset with no musician scores (experimental). */
export type OrchestraMode = "reference" | "copy" | "idle";
export const COVER_SIZE = 512;

export const MOD_ROOT = "/Game/Mods/MaestroCustomSongs";
export const DEFAULT_TEMPLATE_TRACK = "/Game/Scores/Dvorak_FromTheNewWorld/DA_Track_Dvorak_FromTheNewWorld";
export const GAME_SLOTS = ["Easy", "Medium", "Hard", "Expert"] as const;
export type GameSlot = (typeof GAME_SLOTS)[number];

export class GeneratorError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeneratorError";
  }
}

export interface SongForGame {
  id: string;
  title: string;
  artist: string;
  mapper: string;
  version: string;
  /** One chart per game slot; a slot may reuse another slot's chart. */
  slots: Record<GameSlot, { ir: ChartIR; sourceDifficulty: string }>;
  ogg: Uint8Array;
  oggInfo: OggInfo;
  /** Cover image from the song package (PNG/JPG); without it an original procedural cover is drawn. */
  cover?: Uint8Array;
  orchestra?: OrchestraMode;
  /** Who is on the stage (default: the template's orchestra). Other choices ignore `orchestra`. */
  ensemble?: EnsembleId;
  ffmpeg?: string;
}

export interface GeneratedSong {
  id: string;
  assetName: string;
  root: string;
  trackObjectPath: string;
  /** pak path ("Maestro/Content/...") → bytes */
  files: Map<string, Buffer>;
  /** game paths of generated packages (no extension) */
  packages: string[];
  /** game assets the generated song references (must exist in the install) */
  externalReferences: string[];
  template: string;
  orchestra: OrchestraMode;
  ensemble: EnsembleId;
  cover: "package" | "procedural";
}

/** Unreal reads a trailing "_2020" of a name as a separate number ("_001" is kept: it has a leading zero). */
export const NUMBERED_NAME = /_(0|[1-9]\d*)$/;

/**
 * Asset-safe name: letters, digits and underscore only (dots would break object paths). It never ends in a
 * number: the game would look for (name, 2020) while the pak stores the plain text "name_2020", and the song
 * would be missing from the menu.
 */
export function assetNameFor(songId: string): string {
  let s = songId.replace(/[^A-Za-z0-9_]/g, "_");
  if (NUMBERED_NAME.test(s)) s += "_s";
  if (!/^[A-Za-z0-9_]{3,60}$/.test(s)) throw new GeneratorError(`song id "${songId}" cannot be turned into an asset name`);
  return `MCS_${s}`;
}

const objectPath = (pkg: string) => `${pkg}.${pkg.slice(pkg.lastIndexOf("/") + 1)}`;
const objectName = (pkg: string) => pkg.slice(pkg.lastIndexOf("/") + 1);

// ---------------------------------------------------------------- property helpers

function propsOf(m: PackageModel, i = 0): Property[] {
  const d = m.exports[i]!.data;
  if (!("properties" in d)) throw new GeneratorError(`template export ${m.exports[i]!.objectName} has no tagged properties`);
  return d.properties;
}

function find(props: Property[], name: string): Property {
  const p = props.find((x) => x.name === name);
  if (!p) throw new GeneratorError(`template property ${name} not found`);
  return p;
}

function setValue(props: Property[], name: string, value: PropValue, optional = false) {
  const p = props.find((x) => x.name === name);
  if (!p) {
    if (optional) return;
    throw new GeneratorError(`template property ${name} not found`);
  }
  if (p.value.kind !== value.kind) throw new GeneratorError(`property ${name}: template is ${p.value.kind}, generator wrote ${value.kind}`);
  p.value = value;
}

function softPath(props: Property[], name: string): string {
  const v = find(props, name).value;
  if (v.kind !== "softObject") throw new GeneratorError(`${name} is not a soft object reference`);
  return v.assetPath;
}

/** Collects every /Game soft reference (recursively) and /Game import package. */
export function gameReferences(m: PackageModel): string[] {
  const out = new Set<string>();
  const walk = (v: PropValue) => {
    if (v.kind === "softObject" && v.assetPath.startsWith("/Game/")) out.add(packageOf(v.assetPath));
    else if (v.kind === "struct") v.fields.forEach((f) => walk(f.value));
    else if (v.kind === "array") v.items.forEach(walk);
  };
  for (const e of m.exports) if ("properties" in e.data) e.data.properties.forEach((p) => walk(p.value));
  for (const i of m.imports) if (i.className === "Package" && i.objectName.startsWith("/Game/")) out.add(i.objectName);
  return [...out].sort();
}

/** Replaces exact name-map entries (package paths, object names, object paths). */
function renameNames(m: PackageModel, map: Map<string, string>) {
  m.names = m.names.map((n) => map.get(n) ?? n);
  for (const imp of m.imports) imp.objectName = map.get(imp.objectName) ?? imp.objectName;
  for (const e of m.exports) e.objectName = map.get(e.objectName) ?? e.objectName;
  const walk = (v: PropValue): PropValue => {
    if (v.kind === "softObject") return { ...v, assetPath: map.get(v.assetPath) ?? v.assetPath };
    if (v.kind === "struct") return { ...v, fields: v.fields.map((f) => ({ ...f, value: walk(f.value) })) };
    if (v.kind === "array") return { ...v, items: v.items.map(walk) };
    return v;
  };
  for (const e of m.exports) if ("properties" in e.data) e.data.properties = e.data.properties.map((p) => ({ ...p, value: walk(p.value) }));
}

/** Rename a package (path + object name + object path) inside its own model. */
function renamePackage(m: PackageModel, fromPkg: string, toPkg: string, extra: Array<[string, string]> = []) {
  renameNames(m, new Map<string, string>([
    [fromPkg, toPkg],
    [objectName(fromPkg), objectName(toPkg)],
    [objectPath(fromPkg), objectPath(toPkg)],
    ...extra,
  ]));
}

function text(s: string): PropValue {
  return { kind: "text", text: { history: "none", flags: 2, invariant: s } };
}

function deterministicGuid(...parts: Array<string | Uint8Array>): Buffer {
  const h = createHash("md5");
  for (const p of parts) h.update(p);
  return h.digest();
}

// ---------------------------------------------------------------- generation

interface TemplateSet {
  track: string;
  maps: Record<GameSlot, string>;
  orchestraConfig: string;
  score: string;
  flatScore: string;
  cue: string;
  wave: string;
  failWave: string;
  orchestraScore: string;
  coverTexture: string;
}

export function resolveTemplate(g: GameAssets, trackPkg = DEFAULT_TEMPLATE_TRACK): TemplateSet {
  const t = g.loadPackage(trackPkg);
  const tp = propsOf(t);
  const mapFor = (slot: GameSlot) => {
    const v = find(tp, slot).value;
    if (v.kind !== "object" || v.value >= 0) throw new GeneratorError(`template ${slot} is not an import`);
    const imp = t.imports[-v.value - 1]!;
    const pkg = t.imports[-imp.outerIndex - 1]!.objectName;
    return pkg;
  };
  const maps = Object.fromEntries(GAME_SLOTS.map((s) => [s, mapFor(s)])) as Record<GameSlot, string>;
  const mp = propsOf(g.loadPackage(maps.Easy));
  const score = packageOf(softPath(mp, "Score"));
  const flatScore = packageOf(softPath(mp, "FlatScreenScore"));
  const cue = packageOf(softPath(propsOf(g.loadPackage(score)), "Sound"));
  const cm = g.loadPackage(cue);
  const waves = cm.exports.flatMap((e) => ("properties" in e.data ? e.data.properties.filter((p) => p.name === "SoundWaveAssetPtr").map((p) => (p.value.kind === "softObject" ? packageOf(p.value.assetPath) : "")) : []));
  const failWave = waves.find((w) => /\/FailMode_/i.test(w));
  const wave = waves.find((w) => !/\/FailMode_/i.test(w));
  if (!wave || !failWave) throw new GeneratorError(`template cue ${cue} does not have the expected main + FailMode wave players`);
  const oc = find(tp, "OrchestraConfigAsset").value;
  const ocImp = oc.kind === "object" && oc.value < 0 ? t.imports[-oc.value - 1]! : undefined;
  const orchestraScore = packageOf(softPath(mp, "OrchestraScore"));
  const coverTexture = packageOf(softPath(tp, "CardImage")); // the game's BGRA composer card
  return { track: trackPkg, maps, orchestraConfig: ocImp ? t.imports[-ocImp.outerIndex - 1]!.objectName : "", score, flatScore, cue, wave, failWave, orchestraScore, coverTexture };
}

/** SoundWave native tail: guid-bool, bCooked, 1 format (FName), inline bulk data, compressed-data GUID. */
function rebuildWaveTail(tail: Buffer, ogg: Uint8Array, guid: Buffer): { tail: Buffer; payloadOffsetInTail: number } {
  if (tail.length < 40 + 16) throw new GeneratorError("template SoundWave tail too short");
  const hasObjGuid = tail.readUInt32LE(0);
  const cooked = tail.readUInt32LE(4);
  const formats = tail.readUInt32LE(8);
  const flags = tail.readUInt32LE(20);
  const count = tail.readUInt32LE(24);
  if (hasObjGuid !== 0 || cooked !== 1 || formats !== 1 || (flags & 0x40) === 0 || (flags & 0x2000) !== 0 || tail.length !== 40 + count + 16) {
    throw new GeneratorError("template SoundWave is not a single inline OGG format (unsupported layout)");
  }
  const head = Buffer.from(tail.subarray(0, 40));
  head.writeUInt32LE(ogg.length, 24); // element count
  head.writeUInt32LE(ogg.length, 28); // size on disk
  head.writeBigInt64LE(0n, 32); // offset in file, patched after layout
  return { tail: Buffer.concat([head, Buffer.from(ogg), guid]), payloadOffsetInTail: 40 };
}

function scoreBeatsValue(templateArr: PropValue, ir: ChartIR): PropValue {
  if (templateArr.kind !== "array" || templateArr.innerStruct !== "ScoreBeat") throw new GeneratorError("template ScoreBeats has an unexpected type");
  const sample = templateArr.items[0];
  if (!sample || sample.kind !== "struct") throw new GeneratorError("template ScoreBeats is empty");
  const items: PropValue[] = ir.events.map((e) => ({
    kind: "struct",
    structName: "ScoreBeat",
    fields: sample.fields.map((f) => {
      if (f.name === "BeatIndex") return { ...f, value: { kind: "int", value: e.beatIndex } as PropValue };
      if (f.name === "Tokens") {
        if (f.value.kind !== "array") throw new GeneratorError("ScoreBeat.Tokens is not an array");
        return { ...f, value: { ...f.value, items: e.tokens.map((t) => ({ kind: "byte", value: t }) as PropValue) } };
      }
      if (f.name === "TokenType") return { ...f, value: { kind: "byte", value: e.tokenType } as PropValue };
      throw new GeneratorError(`ScoreBeat has an unknown field ${f.name} in this build`);
    }),
  }));
  return { ...templateArr, items };
}

/** Section name in this score: VR `Score_400_<side>`, flat screen `Score_Flat_<mapped side>`. */
function sectionName(profile: GestureProfile, side: number, flat: boolean): string {
  if (!flat) return `${profile.vrSectionPrefix}${side}`;
  const f = profile.flatSide[side];
  if (f === undefined) throw new GeneratorError(`no flat-screen section for side ${side}`);
  return `${profile.flatSectionPrefix}${f}`;
}

/** Items cloned from the template's first entry, so the struct layout is the game's own. */
function structItems(templateArr: PropValue, structName: string, rows: Array<Record<string, PropValue>>): PropValue {
  if (templateArr.kind !== "array" || templateArr.innerStruct !== structName) throw new GeneratorError(`template ${structName} list has an unexpected type`);
  const sample = templateArr.items[0];
  if (!sample || sample.kind !== "struct") throw new GeneratorError(`template ${structName} list is empty: cannot copy its layout`);
  return {
    ...templateArr,
    items: rows.map((row) => ({
      kind: "struct",
      structName,
      fields: sample.fields.map((f) => {
        if (!(f.name in row)) throw new GeneratorError(`${structName} has an unknown field ${f.name} in this build`);
        return { ...f, value: row[f.name]! };
      }),
    })),
  };
}

function buildScore(g: GameAssets, templatePkg: string, newPkg: string, cuePkgOld: string, cuePkgNew: string, ir: ChartIR, flat: boolean, ensemble: EnsembleId): PackageModel {
  const profile = getProfile(ir.profile);
  const m = g.loadPackage(templatePkg);
  renamePackage(m, templatePkg, newPkg, [[objectPath(cuePkgOld), objectPath(cuePkgNew)], [cuePkgOld, cuePkgNew]]);
  const p = propsOf(m);
  setValue(p, "Beats", { kind: "array", innerType: "FloatProperty", items: ir.beats.map((b) => ({ kind: "float", value: b })) });
  setValue(p, "NumInitialBeatsToSkip", { kind: "int", value: ir.countInBeats });
  setValue(p, "ApplauseTime", { kind: "float", value: ir.applauseTimeSec });
  setValue(p, "ScoreBeats", scoreBeatsValue(find(p, "ScoreBeats").value, ir));
  const cues = find(p, "ScoreCues").value;
  if (ir.cues.length) {
    setValue(p, "ScoreCues", structItems(cues, "ScoreCue", ir.cues.map((c) => ({
      BeatIndex: { kind: "int", value: c.beatIndex } as PropValue,
      Instrument: { kind: "name", value: ensemble === DEFAULT_ENSEMBLE ? profile.cueInstruments[c.instrument] : CUE_TARGET_NAMES[cueTarget(ensemble, c.instrument)] } as PropValue,
    }))));
  } else if (cues.kind === "array") setValue(p, "ScoreCues", { ...cues, items: [] });
  const dyn = find(p, "ScoreDynamics").value;
  if (ir.dynamics.length) {
    const musicians = (dyn.kind === "array" && dyn.items[0]?.kind === "struct" ? dyn.items[0].fields.find((f) => f.name === "MusicianIds")?.value : undefined) as PropValue | undefined;
    if (!musicians || musicians.kind !== "array") throw new GeneratorError("template ScoreDynamics has no MusicianIds list");
    setValue(p, "ScoreDynamics", structItems(dyn, "ScoreDynamics", ir.dynamics.map((d) => ({
      DynamicsType: { kind: "enum", enumType: "EDynamicsType", value: profile.dynamicsEnum[d.kind]! } as PropValue,
      Instrument: { kind: "name", value: sectionName(profile, d.side, flat) } as PropValue,
      MusicianIds: { ...musicians, items: [] } as PropValue, // the whole section (the game also has entries without musicians)
      BeatIndexBegin: { kind: "int", value: d.beginBeat } as PropValue,
      BeatIndexEnd: { kind: "int", value: d.endBeat } as PropValue,
    }))));
  } else if (dyn.kind === "array") setValue(p, "ScoreDynamics", { ...dyn, items: [] });
  const inst = find(p, "ScoreInstruments").value;
  if (ir.sections.length) {
    setValue(p, "ScoreInstruments", structItems(inst, "ScoreInstrument", ir.sections.map((s) => ({
      BeatIndexBegin: { kind: "int", value: s.beatIndex } as PropValue,
      Instrument: { kind: "name", value: sectionName(profile, s.side, flat) } as PropValue,
    }))));
  } else if (inst.kind === "array" && inst.items[0]?.kind === "struct") {
    const first = inst.items[0];
    setValue(p, "ScoreInstruments", { ...inst, items: [{ ...first, fields: first.fields.map((f) => (f.name === "BeatIndexBegin" ? { ...f, value: { kind: "int", value: ir.countInBeats } as PropValue } : f)) }] });
  }
  // Own signature of our own chart — never a copied one. Meaning of the field is unconfirmed.
  const sig = createHash("md5").update(JSON.stringify({ beats: ir.beats, events: ir.events.map((e) => [e.beatIndex, e.tokens, e.tokenType]), sections: ir.sections, dynamics: ir.dynamics, cues: ir.cues })).digest("hex");
  setValue(p, "HashSignature", { kind: "str", value: sig });
  return m;
}

export function generateSong(g: GameAssets, song: SongForGame, templateTrack = DEFAULT_TEMPLATE_TRACK): GeneratedSong {
  const T = resolveTemplate(g, templateTrack);
  const A = assetNameFor(song.id);
  const root = `${MOD_ROOT}/${A}`;
  const W = `${root}/SW_${A}`;
  const C = `${root}/Cue_${A}`;
  const TR = `${root}/DA_Track_${A}`;
  const COV = `${root}/T_${A}_Cover`;
  const ORC = `${root}/OrchestraScore_${A}`;
  const STAGE = `${root}/DA_Orchestra_${A}`;
  const ensemble = song.ensemble ?? DEFAULT_ENSEMBLE;
  const total = song.oggInfo.durationSec;
  const models = new Map<string, { model: PackageModel; patch?: Parameters<typeof serializePackage>[1]; serialize?: () => ReturnType<typeof serializePackage> }>();

  // SoundWave
  const wm = g.loadPackage(T.wave);
  renamePackage(wm, T.wave, W);
  const wp = propsOf(wm);
  setValue(wp, "NumChannels", { kind: "int", value: song.oggInfo.channels });
  setValue(wp, "SampleRate", { kind: "int", value: song.oggInfo.sampleRate });
  setValue(wp, "Duration", { kind: "float", value: total });
  setValue(wp, "TotalSamples", { kind: "float", value: song.oggInfo.totalSamples });
  const wd = wm.exports[0]!.data;
  if (!("tail" in wd)) throw new GeneratorError("template SoundWave has no native tail");
  const rebuilt = rebuildWaveTail(wd.tail, song.ogg, deterministicGuid("mcs-wave", song.id, song.ogg));
  wd.tail = rebuilt.tail;
  const oggLen = song.ogg.length;
  models.set(W, {
    model: wm,
    patch: (i, data, abs) => {
      if (i !== 0) return data;
      const payloadStart = data.length - 16 - oggLen;
      const out = Buffer.from(data);
      out.writeBigInt64LE(BigInt(abs + payloadStart), payloadStart - 8);
      return out;
    },
  });

  // SoundCue: both wave players → our wave. The players also hold a hard reference (an import: package plus
  // object name), and that is what the game plays: with only the package renamed the song is silent.
  const cm = g.loadPackage(T.cue);
  renamePackage(cm, T.cue, C, [[objectPath(T.wave), objectPath(W)], [objectPath(T.failWave), objectPath(W)], [T.wave, W], [T.failWave, W], [objectName(T.wave), objectName(W)], [objectName(T.failWave), objectName(W)]]);
  setValue(propsOf(cm), "Duration", { kind: "float", value: total });
  models.set(C, { model: cm });

  // Cover texture (own pixels; layout of the game's BGRA composer card)
  const pixels = song.cover ? imageToBgra(song.cover, COVER_SIZE, song.ffmpeg) : proceduralCover(song.id, COVER_SIZE);
  const tex = textureFromTemplate(g, T.coverTexture, COVER_SIZE, COVER_SIZE, pixels);
  renamePackage(tex.model, T.coverTexture, COV);
  models.set(COV, { model: tex.model, serialize: () => serializeTexture(tex.model, tex.payloadOffset) });

  // Orchestra score
  const orchestraMode = song.orchestra ?? "reference";
  let orchestraPath = objectPath(T.orchestraScore);
  let stagePkg = T.orchestraConfig;
  const stage = stageSource(ensemble);
  if (stage) {
    // another song's musicians: referenced as they are, or our copy without the ones that were not picked
    const from = resolveTemplate(g, stage.track);
    orchestraPath = objectPath(from.orchestraScore);
    stagePkg = from.orchestraConfig;
    if (stage.keep) {
      const om = g.loadPackage(from.orchestraScore);
      renamePackage(om, from.orchestraScore, ORC);
      setValue(propsOf(om), "MusiciansScoreAssets", filterMusicians(find(propsOf(om), "MusiciansScoreAssets").value, stage.keep));
      models.set(ORC, { model: om });
      orchestraPath = objectPath(ORC);
      const sm = g.loadPackage(from.orchestraConfig);
      renamePackage(sm, from.orchestraConfig, STAGE);
      setValue(propsOf(sm), "Seats", filterSeats(find(propsOf(sm), "Seats").value, stage.keep, stage.move));
      models.set(STAGE, { model: sm });
      stagePkg = STAGE;
    }
  } else if (orchestraMode !== "reference") {
    const om = g.loadPackage(T.orchestraScore);
    renamePackage(om, T.orchestraScore, ORC);
    if (orchestraMode === "idle") {
      const mv = find(propsOf(om), "MusiciansScoreAssets").value;
      if (mv.kind !== "map") throw new GeneratorError("template OrchestraScore map is not readable");
      setValue(propsOf(om), "MusiciansScoreAssets", { ...mv, entries: [] });
    }
    models.set(ORC, { model: om });
    orchestraPath = objectPath(ORC);
  }

  // Scores and maps, one per distinct source chart
  const mapPkgs = {} as Record<GameSlot, string>;
  const built = new Map<string, string>();
  for (const slot of GAME_SLOTS) {
    const { ir, sourceDifficulty } = song.slots[slot];
    const key = sourceDifficulty;
    if (built.has(key)) {
      mapPkgs[slot] = built.get(key)!;
      continue;
    }
    const S = `${root}/Score_${A}_${slot}`;
    const SF = `${root}/Score_${A}_Flat_${slot}`;
    const M = `${root}/Map_${A}_${slot}`;
    models.set(S, { model: buildScore(g, T.score, S, T.cue, C, ir, false, ensemble) });
    models.set(SF, { model: buildScore(g, T.flatScore, SF, T.cue, C, ir, true, ensemble) });
    const mm = g.loadPackage(T.maps.Easy);
    renamePackage(mm, T.maps.Easy, M, [[objectPath(T.score), objectPath(S)], [objectPath(T.flatScore), objectPath(SF)]]);
    const mp = propsOf(mm);
    setValue(mp, "CachedDuration", { kind: "float", value: total });
    for (const tag of ["AchievementTag_FiveStars", "LeaderboardTag"]) {
      const v = find(mp, tag).value;
      if (v.kind === "struct") setValue(mp, tag, { ...v, fields: v.fields.map((f) => (f.name === "TagName" ? { ...f, value: { kind: "name", value: "None" } as PropValue } : f)) });
    }
    setValue(mp, "ScoringKey", { kind: "name", value: `${A}_${slot}` });
    setValue(mp, "Key", { kind: "name", value: A });
    setValue(mp, "Name", text(song.title));
    setValue(mp, "bIsReleased", { kind: "bool", value: true });
    setValue(mp, "bUnlockedByDefault", { kind: "bool", value: true }, true);
    setValue(mp, "bUnlockedByDefault_Switch", { kind: "bool", value: true }, true);
    setValue(mp, "OrchestraScore", { kind: "softObject", assetPath: orchestraPath, subPath: "" });
    setValue(mp, "Icon", { kind: "softObject", assetPath: objectPath(COV), subPath: "" });
    models.set(M, { model: mm });
    mapPkgs[slot] = M;
    built.set(key, M);
  }

  // TrackAsset: difficulty imports → our maps
  const tm = g.loadPackage(T.track);
  const trackRenames: Array<[string, string]> = [];
  for (const slot of GAME_SLOTS) {
    trackRenames.push([T.maps[slot], mapPkgs[slot]], [objectName(T.maps[slot]), objectName(mapPkgs[slot])]);
  }
  if (stagePkg !== T.orchestraConfig) trackRenames.push([T.orchestraConfig, stagePkg], [objectName(T.orchestraConfig), objectName(stagePkg)]);
  renamePackage(tm, T.track, TR, trackRenames);
  const tp = propsOf(tm);
  setValue(tp, "Name", text(song.title));
  setValue(tp, "Composer", text(song.artist));
  setValue(tp, "ComposerDescription", text(`Custom song mapped by ${song.mapper}`), true);
  setValue(tp, "Year", text(""), true);
  setValue(tp, "Description", text(`Maestro Custom Songs — ${song.id} ${song.version}`), true);
  setValue(tp, "TrackPreview", { kind: "softObject", assetPath: objectPath(W), subPath: "" });
  setValue(tp, "ScoreImage", { kind: "softObject", assetPath: objectPath(COV), subPath: "" });
  setValue(tp, "CardImage", { kind: "softObject", assetPath: objectPath(COV), subPath: "" });
  models.set(TR, { model: tm });

  const files = new Map<string, Buffer>();
  const external = new Set<string>();
  for (const [pkg, { model, patch, serialize }] of models) {
    const out = serialize ? serialize() : serializePackage(model, patch);
    files.set(toPakPath(pkg, ".uasset"), out.uasset);
    files.set(toPakPath(pkg, ".uexp"), out.uexp);
    for (const r of gameReferences(model)) if (!models.has(r)) external.add(r);
  }
  return { id: song.id, assetName: A, root, trackObjectPath: objectPath(TR), files, packages: [...models.keys()], externalReferences: [...external].sort(), template: T.track, orchestra: orchestraMode, ensemble, cover: song.cover ? "package" : "procedural" };
}
