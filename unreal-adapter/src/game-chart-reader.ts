/**
 * Reads Maestro's own songs out of the installed game (read-only) and turns a song's charts back into our
 * beatmap form, so the editor can show how the game's charts are made. The result is a study copy: it holds
 * the game's own chart and audio, which belong to the game's makers, and must never be exported or shared
 * (the exporter refuses projects tagged MAESTRO_ORIGINAL_TAG).
 */
import { sortCues } from "../../src/core/beatmap-io";
import { DYNAMICS_KINDS, SIDES, type Beatmap, type Cue, type CueInstrument, type Dynamics, type DynamicsKind, type Note, type Side, type SideChange } from "../../src/core/types";
import { GAME_SLOTS, type GameSlot } from "./asset-generator";
import { GameAssets, packageOf } from "./game-assets";
import type { GestureProfile } from "./gesture-mapper";
import type { Property, PropValue } from "./pak/properties";

export { MAESTRO_ORIGINAL_TAG } from "../../src/core/types";

export class GameChartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GameChartError";
  }
}

export interface GameSongEntry {
  /** TrackAsset package, e.g. /Game/Scores/Dvorak_FromTheNewWorld/DA_Track_Dvorak_FromTheNewWorld */
  track: string;
  title: string;
  composer: string;
  /** Base game, or the DLC/event the song comes with. */
  collection: string;
}

export interface GameChart {
  slot: GameSlot;
  beatmap: Beatmap;
  /** Cues for instruments outside our list (choirs, soloists, percussion) and Fermata dynamics have no place in our format; they are counted, not dropped silently. */
  skipped: { cues: number; fermata: number };
}

export interface GameSongCharts {
  entry: GameSongEntry;
  charts: GameChart[];
  /** Length of the song's audio. */
  durationMs: number;
  /** The song's own Ogg Vorbis audio, for listening in the editor (kept in memory, never written by us). */
  ogg: Buffer | null;
}

const props = (g: GameAssets, pkg: string): Property[] => {
  const d = g.loadPackage(pkg).exports[0]!.data;
  return "properties" in d ? d.properties : [];
};
const get = (ps: Property[], name: string): PropValue | undefined => ps.find((p) => p.name === name)?.value;
const field = (v: PropValue, name: string): PropValue | undefined => (v.kind === "struct" ? v.fields.find((f) => f.name === name)?.value : undefined);
const num = (v: PropValue | undefined): number => (v && (v.kind === "int" || v.kind === "float" || v.kind === "byte") ? v.value : NaN);

/** String tables (song titles, composers), parsed from their cooked form: namespace, count, key/value pairs. */
class StringTables {
  private readonly cache = new Map<string, Map<string, string>>();
  constructor(private readonly g: GameAssets) {}
  lookup(tablePath: string, key: string): string | undefined {
    const pkg = packageOf(tablePath);
    let table = this.cache.get(pkg);
    if (!table) {
      table = new Map();
      try {
        const d = this.g.loadPackage(pkg).exports[0]!.data;
        if ("tail" in d) {
          const b = d.tail;
          let o = 4; // 4 bytes before the namespace
          const fstr = (): string => {
            const n = b.readInt32LE(o);
            o += 4;
            if (n === 0) return "";
            if (n > 0) { const s = b.toString("latin1", o, o + n - 1); o += n; return s; }
            const s = b.toString("utf16le", o, o + (-n - 1) * 2);
            o += -n * 2;
            return s;
          };
          fstr();
          const count = b.readInt32LE(o);
          o += 4;
          for (let i = 0; i < count; i++) { const k = fstr(); table.set(k, fstr()); }
        }
      } catch {
        /* unreadable table: callers fall back to the folder name */
      }
      this.cache.set(pkg, table);
    }
    return table.get(key);
  }
  text(v: PropValue | undefined): string | undefined {
    if (v?.kind !== "text") return undefined;
    const t = v.text as { history?: string; table?: string; key?: string; source?: string };
    if (t.history === "stringTable" && t.table && t.key) return this.lookup(t.table, t.key)?.trim();
    if (t.history === "base" && t.source) return t.source.trim();
    return undefined;
  }
}

const prettyFolder = (track: string) => track.split("/").slice(-2, -1)[0]!.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
const collectionOf = (catalog: string) => (/\/DLC\/DLC_(\w+)\//.exec(catalog)?.[1] ?? /\/EVENT\/Event_(\w+)\//.exec(catalog)?.[1] ?? "Base game");

/** Every song in the game's catalogs (base game, DLCs, events), without the tutorial. */
export function listGameSongs(g: GameAssets): GameSongEntry[] {
  const st = new StringTables(g);
  const catalogs = g.list((p) => /\/DA_Tracks[^/]*\.uasset$/.test(p)).map((p) => p.replace(/\.uasset$/, ""));
  const out: GameSongEntry[] = [];
  const seen = new Set<string>();
  for (const cat of catalogs) {
    const list = get(props(g, cat), "TrackAssets");
    if (list?.kind !== "array") continue;
    for (const it of list.items) {
      if (it.kind !== "softObject") continue;
      const track = packageOf(it.assetPath);
      if (seen.has(track) || /MasterClass/i.test(track) || /\/Mods\//.test(track)) continue;
      seen.add(track);
      let tp: Property[];
      try {
        tp = props(g, track);
      } catch {
        continue;
      }
      out.push({ track, title: st.text(get(tp, "Name")) || prettyFolder(track), composer: st.text(get(tp, "Composer")) ?? "", collection: collectionOf(cat) });
    }
  }
  return out.sort((a, b) => a.collection.localeCompare(b.collection) || a.title.localeCompare(b.title));
}

/** Map package of each difficulty (several difficulties may share one map). */
function mapsOf(g: GameAssets, track: string): Record<GameSlot, string> {
  const t = g.loadPackage(track);
  const tp = props(g, track);
  const out = {} as Record<GameSlot, string>;
  for (const slot of GAME_SLOTS) {
    const v = get(tp, slot);
    if (v?.kind !== "object" || v.value >= 0) throw new GameChartError(`${track}: ${slot} is not a map reference`);
    const imp = t.imports[-v.value - 1]!;
    out[slot] = t.imports[-imp.outerIndex - 1]!.objectName;
  }
  return out;
}

const softPkg = (ps: Property[], name: string): string => {
  const v = get(ps, name);
  if (v?.kind !== "softObject") throw new GameChartError(`missing ${name}`);
  return packageOf(v.assetPath);
};

/** The song's own Ogg Vorbis stream from its SoundWave (inline payload, as in every song of this build). */
function readSongOgg(g: GameAssets, score: string): { ogg: Buffer | null; durationMs: number } {
  const cue = softPkg(props(g, score), "Sound");
  const cm = g.loadPackage(cue);
  const wave = cm.exports
    .flatMap((e) => ("properties" in e.data ? e.data.properties : []))
    .filter((p) => p.name === "SoundWaveAssetPtr" && p.value.kind === "softObject")
    .map((p) => packageOf((p.value as { assetPath: string }).assetPath))
    .find((w) => !/\/FailMode_/i.test(w));
  if (!wave) return { ogg: null, durationMs: 0 };
  const dur = num(get(props(g, wave), "Duration"));
  try {
    const uexp = g.read(`${wave}.uexp`);
    const at = uexp.indexOf(Buffer.from("OggS"));
    const size = at >= 20 ? uexp.readUInt32LE(at - 12) : 0;
    return { ogg: at >= 0 && size > 0 && at + size <= uexp.length ? Buffer.from(uexp.subarray(at, at + size)) : null, durationMs: Math.round(dur * 1000) };
  } catch {
    return { ogg: null, durationMs: Math.round(dur * 1000) };
  }
}

const DYNAMICS_BY_ENUM: Record<string, DynamicsKind> = Object.fromEntries(DYNAMICS_KINDS.map((k) => [`EDynamicsType::${k[0]!.toUpperCase()}${k.slice(1)}`, k]));

/** Nearest side of our set for a section name like Score_400_65. */
function sideOf(instrument: string, profile: GestureProfile): Side | undefined {
  if (!instrument.startsWith(profile.vrSectionPrefix)) return undefined;
  const n = Number(instrument.slice(profile.vrSectionPrefix.length));
  if (!Number.isFinite(n)) return undefined;
  return [...SIDES].sort((a, b) => Math.abs(a - n) - Math.abs(b - n))[0];
}

/** Converts one VR ScoreAsset into a beatmap (times in ms from the start of the song's audio). */
export function scoreToBeatmap(ps: Property[], profile: GestureProfile): GameChart["beatmap"] & { skipped: GameChart["skipped"] } {
  const beatsV = get(ps, "Beats");
  const beats = beatsV?.kind === "array" ? beatsV.items.map(num) : [];
  if (beats.length < 2) throw new GameChartError("score has no beat grid");
  const ms = (i: number) => Math.max(0, Math.round((beats[Math.min(Math.max(0, i), beats.length - 1)] ?? 0) * 1000));
  const laneOf = new Map(profile.laneToToken.map((tok, lane) => [tok, lane]));
  // gestures per millisecond (two beats closer than 1 ms land on the same time and are merged)
  const byTime = new Map<number, { counts: Map<number, number>; low: boolean }>();
  const sb = get(ps, "ScoreBeats");
  if (sb?.kind === "array") for (const it of sb.items) {
    const t = ms(num(field(it, "BeatIndex")));
    const at = byTime.get(t) ?? { counts: new Map<number, number>(), low: false };
    if (num(field(it, "TokenType")) === profile.tokenTypeLow) at.low = true;
    const toks = field(it, "Tokens");
    if (toks?.kind === "array") for (const x of toks.items) {
      const lane = laneOf.get(num(x));
      if (lane !== undefined) at.counts.set(lane, (at.counts.get(lane) ?? 0) + 1);
    }
    byTime.set(t, at);
  }
  const notes: Note[] = [];
  for (const [t, { counts, low }] of byTime) {
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    for (const [lane, c] of [...counts].sort((a, b) => a[0] - b[0])) {
      const n: Note = { t, lane, type: "tap" };
      if (c >= 2) n.accent = Math.min(3, c) as 2 | 3;
      else if (low && total === 1) n.low = true;
      notes.push(n);
    }
  }
  notes.sort((a, b) => a.t - b.t || a.lane - b.lane);
  // tempo: the game's grid is uneven, so the editor gets the typical beat length; note times stay exact
  const skip = Math.max(0, num(get(ps, "NumInitialBeatsToSkip")) || 0);
  const gaps = beats.slice(1).map((b, i) => b - beats[i]!).filter((d) => d > 0.15 && d < 3).sort((a, b) => a - b);
  const beatSec = gaps[gaps.length >> 1] ?? 0.5;
  const bpm = Math.min(400, Math.max(20, Math.round((60 / beatSec) * 10) / 10));
  const offsetMs = Math.max(-10000, Math.min(10000, ms(skip) % Math.round(beatSec * 1000)));
  const sides: SideChange[] = [];
  const si = get(ps, "ScoreInstruments");
  if (si?.kind === "array") for (const it of si.items) {
    const ins = field(it, "Instrument");
    const side = ins?.kind === "name" ? sideOf(ins.value, profile) : undefined;
    if (side === undefined) continue;
    const t = ms(num(field(it, "BeatIndexBegin")));
    if (sides.length && sides[sides.length - 1]!.t === t) sides[sides.length - 1]!.side = side;
    else if (!sides.length || sides[sides.length - 1]!.side !== side) sides.push({ t, side });
  }
  sides.sort((a, b) => a.t - b.t);
  const dynamics: Dynamics[] = [];
  let fermata = 0;
  const sd = get(ps, "ScoreDynamics");
  if (sd?.kind === "array") for (const it of sd.items) {
    const ty = field(it, "DynamicsType");
    const kind = ty?.kind === "enum" ? DYNAMICS_BY_ENUM[ty.value] : undefined;
    if (!kind) { fermata++; continue; }
    const ins = field(it, "Instrument");
    const side = ins?.kind === "name" ? sideOf(ins.value, profile) : undefined;
    const t = ms(num(field(it, "BeatIndexBegin")));
    const endT = Math.max(t, ms(num(field(it, "BeatIndexEnd"))));
    dynamics.push({ t, endT, kind, ...(side ? { side } : {}) });
  }
  dynamics.sort((a, b) => a.t - b.t || a.endT - b.endT);
  const cueByName = new Map(Object.entries(profile.cueInstruments).map(([ours, game]) => [game as string, ours as CueInstrument]));
  const cues: Cue[] = [];
  let otherCues = 0;
  const sc = get(ps, "ScoreCues");
  if (sc?.kind === "array") for (const it of sc.items) {
    const ins = field(it, "Instrument");
    const instrument = ins?.kind === "name" ? cueByName.get(ins.value) : undefined;
    if (instrument) cues.push({ t: ms(num(field(it, "BeatIndex"))), instrument });
    else otherCues++;
  }
  return {
    formatVersion: 1,
    timing: { bpm, offsetMs, snap: 4 },
    notes,
    ...(sides.length ? { sides } : {}),
    ...(dynamics.length ? { dynamics } : {}),
    ...(cues.length ? { cues: sortCues(cues) } : {}),
    skipped: { cues: otherCues, fermata },
  };
}

/** All four difficulties of a game song, plus its audio. */
export function readGameSong(g: GameAssets, track: string, profile: GestureProfile): GameSongCharts {
  const entry = listGameSongs(g).find((e) => e.track === track);
  if (!entry) throw new GameChartError(`not a song of the installed game: ${track}`);
  const maps = mapsOf(g, track);
  const charts: GameChart[] = [];
  let audio: { ogg: Buffer | null; durationMs: number } | undefined;
  for (const slot of GAME_SLOTS) {
    const score = softPkg(props(g, maps[slot]), "Score");
    audio ??= readSongOgg(g, score);
    const { skipped, ...beatmap } = scoreToBeatmap(props(g, score), profile);
    charts.push({ slot, beatmap, skipped });
  }
  return { entry, charts, durationMs: audio?.durationMs ?? 0, ogg: audio?.ogg ?? null };
}
