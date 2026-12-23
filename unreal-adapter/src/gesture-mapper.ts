/**
 * Versioned lane → gesture profiles. A profile is tied to a game build and carries its verification
 * status; "hypothesis" profiles must never be presented as confirmed.
 */
import type { CueTarget } from "../../src/core/ensemble";
import type { CueInstrument } from "../../src/core/types";

/**
 * hypothesis: nothing confirmed; tokens-confirmed-static: token values ↔ names read from the game's own
 * reflection data, lane choice and in-game presentation still untested; verified-in-game: VR test passed.
 */
export type ProfileStatus = "hypothesis" | "tokens-confirmed-static" | "verified-in-game";

export interface GestureProfile {
  id: string;
  steamBuildId: string;
  status: ProfileStatus;
  /** lane (0–5: Down, Left, Right, Up, DownLeft, DownRight) → value stored in ScoreBeat.Tokens */
  laneToToken: [number, number, number, number, number, number];
  tokenNames: Record<number, string>;
  /** TokenType for an ordinary gesture (always 1 token in the game's charts). */
  tokenTypeNormal: number;
  /** TokenType for a gesture with the hand held low (1 token). */
  tokenTypeLow: number;
  /** TokenType for a both-hands accent (2–3 tokens on the beat). */
  tokenTypeAccent: number;
  /** Section names: VR `Score_400_<side>`, flat screen `Score_Flat_<flatSide[side]>`. */
  vrSectionPrefix: string;
  flatSectionPrefix: string;
  /** VR side → flat-screen side (majority pairing in the game's own VR/flat chart pairs). */
  flatSide: Record<number, number>;
  /** EDynamicsType names, by our dynamics kind. */
  dynamicsEnum: Record<string, string>;
  /** Instrument names in ScoreCues, by our cue instrument. */
  cueInstruments: Record<CueInstrument, string>;
  /** Largest number of tokens on one beat seen in the game's own charts. */
  maxTokensPerBeat: number;
  /** Count-in beats written to NumInitialBeatsToSkip (the game uses 4 or 8). */
  countInBeats: number;
  supportsHold: boolean;
  source: string;
}

/** As written in the ScoreCues of the game's Dvořák score, whose orchestra our songs use (build 27226664). */
const CUE_INSTRUMENT_NAMES: Record<CueInstrument, string> = { tutti: "Tutti", strings: "Strings", violins: "Violins", violin1: "Violin1", violin2: "Violin2", viola: "Viola", cello: "Cello", doubleBass: "DoubleBass", woodwinds: "Woodwinds", flute: "Flute", oboe: "Oboe", clarinet: "Clarinette", bassoon: "Bassoon", brass: "Brass", horn: "FrenchHorn", trumpet: "Trumpet", trombone: "Trombone", timpani: "Timpani", cymbals: "Cymbals" };

/** The game's names for the places a circle can point at (each exists in the stage setup that needs it, see ensembles.ts). */
export const CUE_TARGET_NAMES: Record<CueTarget, string> = {
  tutti: "Tutti", strings: "Strings", violins: "Violins", woodwinds: "Woodwinds", brass: "Brass", choir: "Choir_Tutti",
  violin1: "Violin1", violin2: "Violin2", viola: "Viola", cello: "Cello", doubleBass: "DoubleBass",
  flute: "Flute", oboe: "Oboe", clarinet: "Clarinette", bassoon: "Bassoon",
  horn: "FrenchHorn", trumpet: "Trumpet", trombone: "Trombone", tuba: "Tuba",
  timpani: "Timpani", cymbals: "Cymbals", bassDrum: "BassDrum", piano: "Piano",
  violinSolo: "ViolinSolo", harpsichord: "Harpsichord", saxophone: "Saxophone", drums: "Drum",
  choirLeft: "Choir_Left", choirCenter: "Choir_Center", choirRight: "Choir_Right",
};

export const PROFILES: Record<string, GestureProfile> = {
  "maestro-27226664-v2": {
    id: "maestro-27226664-v2",
    steamBuildId: "27226664",
    status: "tokens-confirmed-static",
    // Test mapping from UNREAL_INTEGRATION.md: lane 0=Down, 1=Left, 2=Right, 3=Up
    laneToToken: [1, 2, 3, 0, 4, 5],
    // EScoreToken read from Maestro-Win64-Shipping.exe reflection table (name → int64 value), build 27226664
    tokenNames: { 0: "Up", 1: "Down", 2: "Left", 3: "Right", 4: "DownLeft", 5: "DownRight" },
    // EScoreTokenType: Normal=0, Low=1, Accent=2 (same source)
    tokenTypeNormal: 0,
    tokenTypeLow: 1,
    tokenTypeAccent: 2,
    vrSectionPrefix: "Score_400_",
    flatSectionPrefix: "Score_Flat_",
    flatSide: { 40: 75, 65: 75, 90: 105, 115: 105, 140: 135, 165: 135 },
    cueInstruments: CUE_INSTRUMENT_NAMES,
    dynamicsEnum: { sustain: "EDynamicsType::Sustain", cut: "EDynamicsType::Cut", contain: "EDynamicsType::Contain", crescendo: "EDynamicsType::Crescendo", decrescendo: "EDynamicsType::Decrescendo" },
    maxTokensPerBeat: 3,
    countInBeats: 4,
    // EDynamicsType::Sustain is orchestra dynamics, not a gesture type: holds stay unsupported
    supportsHold: false,
    source: "docs/unreal-probe-report.md: EScoreToken/EScoreTokenType/EDynamicsType values from the exe reflection data; 1–3 tokens per beat and skip 4/8 from the game's charts; token types, sections and dynamics from docs/GAME_NOTE_TYPES.md (Normal/Low always 1 token, Accent 2–3)",
  },
  "maestro-27226664-hypothesis-v1": {
    id: "maestro-27226664-hypothesis-v1",
    steamBuildId: "27226664",
    status: "hypothesis",
    // UNREAL_INTEGRATION.md test mapping: lane 0=Down, 1=Left, 2=Right, 3=Up
    laneToToken: [1, 2, 3, 0, 4, 5],
    // EScoreToken as reported for an earlier build; value range 0–5 confirmed statically, meaning not.
    tokenNames: { 0: "Up", 1: "Down", 2: "Left", 3: "Right", 4: "DownLeft", 5: "DownRight" },
    tokenTypeNormal: 0,
    tokenTypeLow: 1,
    tokenTypeAccent: 2,
    vrSectionPrefix: "Score_400_",
    flatSectionPrefix: "Score_Flat_",
    flatSide: { 40: 75, 65: 75, 90: 105, 115: 105, 140: 135, 165: 135 },
    cueInstruments: CUE_INSTRUMENT_NAMES,
    dynamicsEnum: { sustain: "EDynamicsType::Sustain", cut: "EDynamicsType::Cut", contain: "EDynamicsType::Contain", crescendo: "EDynamicsType::Crescendo", decrescendo: "EDynamicsType::Decrescendo" },
    maxTokensPerBeat: 3,
    countInBeats: 4,
    supportsHold: false,
    source: "docs/unreal-probe-report.md (stage A): token values 0–5, 1–3 tokens per beat, TokenType 0/2, skip 4 or 8",
  },
};

export class ProfileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProfileError";
  }
}

export function getProfile(id: string): GestureProfile {
  const p = PROFILES[id];
  if (!p) throw new ProfileError(`unknown gesture profile "${id}" (known: ${Object.keys(PROFILES).join(", ")})`);
  validateProfile(p);
  return p;
}

export function validateProfile(p: GestureProfile): void {
  if (p.laneToToken.length !== 6) throw new ProfileError(`${p.id}: laneToToken needs 6 entries`);
  if (new Set(p.laneToToken).size !== 6) throw new ProfileError(`${p.id}: two lanes map to the same token`);
  for (const t of p.laneToToken) if (!(t in p.tokenNames)) throw new ProfileError(`${p.id}: token ${t} has no name`);
  if (p.countInBeats < 1 || p.countInBeats > 16) throw new ProfileError(`${p.id}: countInBeats out of range`);
  if (p.maxTokensPerBeat < 1) throw new ProfileError(`${p.id}: maxTokensPerBeat must be ≥ 1`);
}

export function laneToToken(p: GestureProfile, lane: number): number {
  const t = p.laneToToken[lane];
  if (t === undefined) throw new ProfileError(`lane ${lane} is outside 0–5`);
  return t;
}
