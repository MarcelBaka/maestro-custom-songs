/**
 * Stage setups for the performers a player picks (src/core/ensemble.ts). Each one comes from a song of the base
 * game that has all of them, so nothing depends on a DLC. A whole setup is only referenced; a part of one is our
 * own copy with the other seats emptied. The choir has no seats: the game shows the choir groups that are listed
 * in the song's OrchestraScore.
 */
import { DEFAULT_ENSEMBLE, playersOf, type EnsembleId, type Player } from "../../src/core/ensemble";
import { CUE_TARGET_NAMES } from "./gesture-mapper";
import type { Property, PropValue } from "./pak/properties";

const S = "/Game/Scores";
const CHOIR_SONG = `${S}/Orff_CarminaBurana_OFortuna/DA_Track_Orff_CarminaBurana_OFortuna`;
const STRINGS_SONG = `${S}/Vivaldi_Winter/DA_Track_Vivaldi_Winter`;
const JAZZ_SONG = `${S}/DukeEllington_Caravan/DA_Track_DukeEllington_Caravan`;

export interface StageSource {
  /** The game song whose stage setup is used. */
  track: string;
  /** Musicians that stay; undefined = the setup as it is. */
  keep?: Set<string>;
  /** A musician who sits elsewhere than in that song, by SeatId. */
  move?: { musician: string; seatId: number };
}

/** In front of the conductor, where the first viola sits (the solo violin's own seat is out of sight on the left). */
const CENTRE_SEAT = 39;

export const musicianId = (p: Player): string => CUE_TARGET_NAMES[p];

/** null = the template song's own orchestra, exactly as before. */
export function stageSource(id: EnsembleId): StageSource | null {
  if (id === DEFAULT_ENSEMBLE) return null;
  if (id === "orchestraChoir") return { track: CHOIR_SONG };
  if (id === "strings") return { track: STRINGS_SONG };
  if (id === "jazz") return { track: JAZZ_SONG };
  const keep = new Set(playersOf(id).map(musicianId));
  if (id === "soloViolin") return { track: STRINGS_SONG, keep, move: { musician: musicianId("violinSolo"), seatId: CENTRE_SEAT } };
  return { track: CHOIR_SONG, keep };
}

const valueOf = (fields: Property[], n: string) => fields.find((f) => f.name === n)?.value;

/** Seats of everyone else become empty and hidden. */
export function filterSeats(seats: PropValue, keep: Set<string>, move?: StageSource["move"]): PropValue {
  if (seats.kind !== "array") throw new Error("OrchestraConfig.Seats is not a list in this build");
  const items = seats.items.map((it): PropValue => {
    if (it.kind !== "struct") throw new Error("OrchestraConfig.Seats has an unexpected type in this build");
    const id = valueOf(it.fields, "MusicianId"), seat = valueOf(it.fields, "SeatId");
    if (id?.kind !== "name" || valueOf(it.fields, "bHideSeat")?.kind !== "bool") throw new Error("a seat has no MusicianId or bHideSeat in this build");
    const set = (musician: string, hidden: boolean): PropValue => {
      const now: Record<string, PropValue> = { MusicianId: { kind: "name", value: musician }, bHideSeat: { kind: "bool", value: hidden } };
      return { ...it, fields: it.fields.map((f) => (now[f.name] ? { ...f, value: now[f.name]! } : f)) };
    };
    if (move && seat?.kind === "int" && seat.value === move.seatId) return set(move.musician, false);
    return keep.has(id.value) && id.value !== move?.musician ? it : set("None", true);
  });
  return { ...seats, items };
}

export function filterMusicians(map: PropValue, keep: Set<string>): PropValue {
  if (map.kind !== "map") throw new Error("OrchestraScore.MusiciansScoreAssets is not a map in this build");
  const entries = map.entries.filter(([k]) => k.kind === "name" && keep.has(k.value));
  const missing = [...keep].filter((k) => !entries.some(([e]) => e.kind === "name" && e.value === k));
  if (missing.length) throw new Error(`the game's stage setup lacks ${missing.join(", ")}`);
  return { ...map, entries };
}
