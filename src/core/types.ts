export type NoteType = "tap" | "hold";

export interface Note {
  t: number;
  /** 0=Down, 1=Left, 2=Right, 3=Up, 4=DownLeft, 5=DownRight */
  lane: number;
  type: NoteType;
  durationMs?: number;
  /** Both hands (Maestro's yellow accent): the gesture counts 2 or 3 times on its beat. */
  accent?: 2 | 3;
  /** Hand held low (Maestro's Low type); only on a beat with a single gesture. */
  low?: true;
}

/** Orchestra section positions used by Maestro (Score_400_<side>); 90 is the centre. */
export const SIDES = [40, 65, 90, 115, 140, 165] as const;
export type Side = (typeof SIDES)[number];
export const DEFAULT_SIDE: Side = 90;
/**
 * Where each side is, seen from the conductor. From the game's own data: cues for the left choir come with
 * sides 65/90, the right choir with 140/165; first violins (left in an orchestra) average 77, cellos and
 * double basses (right) 117–136. Not yet seen in a headset.
 */
export const SIDE_NAMES: Record<Side, string> = { 40: "far left", 65: "left", 90: "centre", 115: "centre-right", 140: "right", 165: "far right" };

/** From time t on, this side of the orchestra plays. */
export interface SideChange {
  t: number;
  side: Side;
}

export const DYNAMICS_KINDS = ["sustain", "cut", "contain", "crescendo", "decrescendo"] as const;
export type DynamicsKind = (typeof DYNAMICS_KINDS)[number];

/** What a section does from t to endT: hold (sustain), release (cut), hold low (contain), louder, quieter. */
export interface Dynamics {
  t: number;
  endT: number;
  kind: DynamicsKind;
  /** Defaults to the side playing at t. */
  side?: Side;
}

/** Who a cue points at: the groups the game cues in the orchestra our songs play with (its Dvořák score). */
export const CUE_INSTRUMENTS = ["tutti", "strings", "violins", "violin1", "violin2", "viola", "cello", "doubleBass", "woodwinds", "flute", "oboe", "clarinet", "bassoon", "brass", "horn", "trumpet", "trombone", "timpani", "cymbals"] as const;
export type CueInstrument = (typeof CUE_INSTRUMENTS)[number];
export const CUE_NAMES: Record<CueInstrument, string> = { tutti: "whole orchestra", strings: "strings", violins: "violins", violin1: "first violins", violin2: "second violins", viola: "violas", cello: "cellos", doubleBass: "double basses", woodwinds: "woodwinds", flute: "flutes", oboe: "oboes", clarinet: "clarinets", bassoon: "bassoons", brass: "brass", horn: "horns", trumpet: "trumpets", trombone: "trombones", timpani: "timpani", cymbals: "cymbals" };

/** Maestro's circle: a ring closes on these musicians and the player points at them at time t to bring them in. */
export interface Cue {
  t: number;
  instrument: CueInstrument;
}

export interface Timing {
  bpm: number;
  offsetMs: number;
  snap: 1 | 2 | 3 | 4 | 6 | 8 | 12 | 16;
}

export interface Beatmap {
  formatVersion: 1;
  timing: Timing;
  notes: Note[];
  /** Optional (game elements): which side plays, section dynamics (long lines) and cues (circles). Absent = not used. */
  sides?: SideChange[];
  dynamics?: Dynamics[];
  cues?: Cue[];
}

export interface DifficultyRef {
  id: string;
  name: string;
  file: string;
  level: number;
}

export interface SongManifest {
  formatVersion: 1;
  id: string;
  title: string;
  artist: string;
  mapper: string;
  version: string;
  description?: string;
  tags?: string[];
  cover?: string;
  audio: {
    file: string;
    sha256: string;
    durationMs: number;
    previewStartMs?: number;
    sourceHint?: string;
  };
  difficulties: DifficultyRef[];
}

export interface IndexPackage {
  variant: "full" | "noaudio";
  url: string;
  sha256: string;
  sizeBytes: number;
}

export interface IndexSong {
  id: string;
  title: string;
  artist: string;
  mapper: string;
  version: string;
  tags?: string[];
  audioSha256: string;
  packages: IndexPackage[];
}

export interface SongIndex {
  formatVersion: 1;
  generatedAt: string;
  songs: IndexSong[];
}

export const ALLOWED_SNAPS = [1, 2, 3, 4, 6, 8, 12, 16] as const;
export const LANES = 6;
/** Lanes of the original format: Down, Left, Right, Up. */
export const BASIC_LANES = 4;

/** Tag on a project opened from the game's own songs: a study copy that the exporter refuses to package. */
export const MAESTRO_ORIGINAL_TAG = "maestro-original";
