/**
 * Versioned lane → gesture profiles. A profile is tied to a game build and carries its verification
 * status; "hypothesis" profiles must never be presented as confirmed.
 */

/**
 * hypothesis: nothing confirmed; tokens-confirmed-static: token values ↔ names read from the game's own
 * reflection data, lane choice and in-game presentation still untested; verified-in-game: VR test passed.
 */
export type ProfileStatus = "hypothesis" | "tokens-confirmed-static" | "verified-in-game";

export interface GestureProfile {
  id: string;
  steamBuildId: string;
  status: ProfileStatus;
  /** lane (0–3) → value stored in ScoreBeat.Tokens */
  laneToToken: [number, number, number, number];
  tokenNames: Record<number, string>;
  /** TokenType for an ordinary tap. */
  tokenTypeNormal: number;
  /** Largest number of tokens on one beat seen in the game's own charts. */
  maxTokensPerBeat: number;
  /** Count-in beats written to NumInitialBeatsToSkip (the game uses 4 or 8). */
  countInBeats: number;
  supportsHold: boolean;
  source: string;
}

export const PROFILES: Record<string, GestureProfile> = {
  "maestro-27226664-v2": {
    id: "maestro-27226664-v2",
    steamBuildId: "27226664",
    status: "tokens-confirmed-static",
    // Test mapping from UNREAL_INTEGRATION.md: lane 0=Down, 1=Left, 2=Right, 3=Up
    laneToToken: [1, 2, 3, 0],
    // EScoreToken read from Maestro-Win64-Shipping.exe reflection table (name → int64 value), build 27226664
    tokenNames: { 0: "Up", 1: "Down", 2: "Left", 3: "Right", 4: "DownLeft", 5: "DownRight" },
    // EScoreTokenType: Normal=0, Low=1, Accent=2 (same source)
    tokenTypeNormal: 0,
    maxTokensPerBeat: 3,
    countInBeats: 4,
    // EDynamicsType::Sustain is orchestra dynamics, not a gesture type: holds stay unsupported
    supportsHold: false,
    source: "docs/unreal-probe-report.md: EScoreToken/EScoreTokenType/EDynamicsType values from the exe reflection data; 1–3 tokens per beat and skip 4/8 from the game's charts",
  },
  "maestro-27226664-hypothesis-v1": {
    id: "maestro-27226664-hypothesis-v1",
    steamBuildId: "27226664",
    status: "hypothesis",
    // UNREAL_INTEGRATION.md test mapping: lane 0=Down, 1=Left, 2=Right, 3=Up
    laneToToken: [1, 2, 3, 0],
    // EScoreToken as reported for an earlier build; value range 0–5 confirmed statically, meaning not.
    tokenNames: { 0: "Up", 1: "Down", 2: "Left", 3: "Right", 4: "DownLeft", 5: "DownRight" },
    tokenTypeNormal: 0,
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
  if (p.laneToToken.length !== 4) throw new ProfileError(`${p.id}: laneToToken needs 4 entries`);
  if (new Set(p.laneToToken).size !== 4) throw new ProfileError(`${p.id}: two lanes map to the same token`);
  for (const t of p.laneToToken) if (!(t in p.tokenNames)) throw new ProfileError(`${p.id}: token ${t} has no name`);
  if (p.countInBeats < 1 || p.countInBeats > 16) throw new ProfileError(`${p.id}: countInBeats out of range`);
  if (p.maxTokensPerBeat < 1) throw new ProfileError(`${p.id}: maxTokensPerBeat must be ≥ 1`);
}

export function laneToToken(p: GestureProfile, lane: number): number {
  const t = p.laneToToken[lane];
  if (t === undefined) throw new ProfileError(`lane ${lane} is outside 0–3`);
  return t;
}
