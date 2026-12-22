/**
 * Converts one beatmap (format v1, with the optional game elements) into a neutral chart IR and then into ScoreAsset data.
 *
 * Time model: beatmap note `t` is milliseconds from the start of the song's audio file (the editor's
 * snapMs already includes offsetMs — it is NOT added again). The generated audio gets
 * `leadInSec` of silence in front, so every time in the IR is `leadInSec + t/1000` seconds.
 * Each note gets its own exact entry in Beats, so quantization error is zero by construction. A beat of the
 * song's grid gives way to a note next to it: see MIN_BEAT_GAP_SEC.
 */
import { DEFAULT_SIDE, type Beatmap, type CueInstrument, type DynamicsKind, type Note, type Side } from "../../src/core/types";
import { laneToToken, type GestureProfile } from "./gesture-mapper";

export class ConversionError extends Error {
  constructor(message: string, readonly problems: string[] = []) {
    super(problems.length ? `${message}:\n - ${problems.join("\n - ")}` : message);
    this.name = "ConversionError";
  }
}

export interface ChartEvent {
  beatIndex: number;
  timeSec: number;
  tokens: number[];
  tokenType: number;
  /** source notes (t in ms, lane) for reports */
  notes: Array<{ t: number; lane: number }>;
}

/** From this beat on, this side of the orchestra plays (ScoreInstruments). */
export interface SectionEvent {
  beatIndex: number;
  side: Side;
}

/** Section dynamics over a span of beats (ScoreDynamics). */
export interface DynamicsEvent {
  beginBeat: number;
  endBeat: number;
  kind: DynamicsKind;
  side: Side;
}

/** The player points at these musicians on this beat (ScoreCues). */
export interface CueEvent {
  beatIndex: number;
  instrument: CueInstrument;
}

export interface ChartIR {
  profile: string;
  bpm: number;
  leadInSec: number;
  countInBeats: number;
  /** Strictly increasing, float32-exact seconds from the start of the generated audio. */
  beats: number[];
  events: ChartEvent[];
  /** Empty when the beatmap sets no sides (the template's own first section is kept). */
  sections: SectionEvent[];
  dynamics: DynamicsEvent[];
  cues: CueEvent[];
  audioDurationSec: number;
  totalDurationSec: number;
  applauseTimeSec: number;
  /** Largest |beats[event.beatIndex] − target| of the notes, in seconds (should be < 0.001). */
  maxQuantizationErrorSec: number;
}

export interface ConvertOptions {
  /** Silence after the song, in seconds. */
  tailSec?: number;
}

const f32 = Math.fround;

/**
 * Beats of the game's own scores are never closer than 50 ms. Note times are whole milliseconds and the grid is
 * not, so without this limit most notes on a beat got a second beat a fraction of a millisecond away.
 */
export const MIN_BEAT_GAP_SEC = 0.05;

export function convertChart(beatmap: Beatmap, audioDurationMs: number, profile: GestureProfile, opts: ConvertOptions = {}): ChartIR {
  const problems: string[] = [];
  const { bpm, offsetMs } = beatmap.timing;
  if (!(bpm > 0)) throw new ConversionError("invalid BPM");
  const beatSec = 60 / bpm;
  const countIn = profile.countInBeats;
  const leadInSec = countIn * beatSec;
  const tailSec = opts.tailSec ?? 2;
  const audioDurationSec = audioDurationMs / 1000;

  // ---- validate notes against the profile (never drop notes silently)
  const holds = beatmap.notes.filter((n) => n.type === "hold");
  if (holds.length && !profile.supportsHold) {
    problems.push(`${holds.length} hold note(s) at ${holds.slice(0, 5).map((n) => `${n.t} ms/lane ${n.lane}`).join(", ")}${holds.length > 5 ? ", …" : ""}: hold is not supported by profile ${profile.id} — convert them to taps in the editor or wait for a verified sustain mapping`);
  }
  for (const n of beatmap.notes) {
    if (n.t < 0 || n.t + (n.durationMs ?? 0) > audioDurationMs) problems.push(`note at ${n.t} ms lane ${n.lane} is outside the audio (0–${audioDurationMs} ms)`);
  }
  const groups = new Map<number, Note[]>();
  for (const n of beatmap.notes) {
    const g = groups.get(n.t) ?? [];
    g.push(n);
    groups.set(n.t, g);
  }
  for (const [t, g] of groups) {
    const lanes = g.map((n) => n.lane);
    if (new Set(lanes).size !== lanes.length) problems.push(`duplicate lane at ${t} ms`);
    const tokens = g.reduce((s, n) => s + (n.accent ?? 1), 0);
    if (tokens > profile.maxTokensPerBeat) problems.push(`${tokens} gestures at ${t} ms (accents count 2 or 3); profile ${profile.id} allows ${profile.maxTokensPerBeat}`);
    if (g.some((n) => n.low) && tokens > 1) problems.push(`low gesture at ${t} ms shares its beat with other gestures; the game uses Low only alone`);
  }
  const sides = beatmap.sides ?? [];
  const dynamics = beatmap.dynamics ?? [];
  const cues = beatmap.cues ?? [];
  for (const c of cues) if (c.t < 0 || c.t > audioDurationMs) problems.push(`cue at ${c.t} ms is outside the audio`);
  for (const s of sides) if (s.t > audioDurationMs) problems.push(`side change at ${s.t} ms is outside the audio`);
  for (const d of dynamics) if (d.t < 0 || d.endT > audioDurationMs || d.endT < d.t) problems.push(`${d.kind} ${d.t}–${d.endT} ms is outside the audio or backwards`);
  if (problems.length) throw new ConversionError("beatmap cannot be converted", problems);

  // ---- beat grid: count-in, every note time, then cues, side changes, dynamics and the song's own grid where there is room
  const beats: number[] = [];
  for (const t of [...groups.keys()].map((ms) => f32(leadInSec + ms / 1000)).sort((a, b) => a - b)) {
    if (!beats.length || t - beats[beats.length - 1]! > 1e-4) beats.push(t);
  }
  const addWhereFree = (times: number[]) => {
    for (const t of times.map(f32)) {
      let i = beats.findIndex((b) => b >= t);
      if (i < 0) i = beats.length;
      if (i > 0 && t - beats[i - 1]! < MIN_BEAT_GAP_SEC) continue;
      if (i < beats.length && beats[i]! - t < MIN_BEAT_GAP_SEC) continue;
      beats.splice(i, 0, t);
    }
  };
  addWhereFree(Array.from({ length: countIn }, (_, k) => k * beatSec));
  addWhereFree(cues.map((c) => leadInSec + c.t / 1000));
  addWhereFree(sides.map((s) => leadInSec + s.t / 1000));
  addWhereFree(dynamics.flatMap((d) => [leadInSec + d.t / 1000, leadInSec + d.endT / 1000]));
  const grid: number[] = [];
  for (let j = Math.ceil(-offsetMs / 1000 / beatSec); ; j++) {
    const songSec = offsetMs / 1000 + j * beatSec;
    if (songSec > audioDurationSec + 1e-9) break;
    if (songSec >= 0) grid.push(leadInSec + songSec);
  }
  addWhereFree(grid);

  // ---- events
  const events: ChartEvent[] = [];
  let maxErr = 0;
  let cursor = 0;
  for (const t of [...groups.keys()].sort((a, b) => a - b)) {
    const target = leadInSec + t / 1000;
    while (cursor < beats.length - 1 && Math.abs(beats[cursor + 1]! - target) <= Math.abs(beats[cursor]! - target)) cursor++;
    const err = Math.abs(beats[cursor]! - target);
    maxErr = Math.max(maxErr, err);
    const g = groups.get(t)!.sort((a, b) => a.lane - b.lane);
    // an accent repeats its direction (Down+Down), as in the game's own charts
    const tokens = g.flatMap((n) => Array<number>(n.accent ?? 1).fill(laneToToken(profile, n.lane)));
    const tokenType = tokens.length > 1 ? profile.tokenTypeAccent : g[0]!.low ? profile.tokenTypeLow : profile.tokenTypeNormal;
    events.push({ beatIndex: cursor, timeSec: beats[cursor]!, tokens, tokenType, notes: g.map((n) => ({ t: n.t, lane: n.lane })) });
  }
  // nearest beat for a cue, a side change or dynamics: its own, or one less than MIN_BEAT_GAP_SEC away
  const beatAt = (ms: number): number => {
    const target = leadInSec + ms / 1000;
    let best = 0;
    for (let i = 1; i < beats.length; i++) if (Math.abs(beats[i]! - target) < Math.abs(beats[best]! - target)) best = i;
    return best;
  };
  const sorted = [...sides].sort((a, b) => a.t - b.t);
  const sections: SectionEvent[] = sorted.map((s) => ({ beatIndex: beatAt(s.t), side: s.side }));
  // the start of the song has a side too: the first change, or the centre, from the end of the count-in
  if (sections.length && sections[0]!.beatIndex > countIn) sections.unshift({ beatIndex: countIn, side: DEFAULT_SIDE });
  if (sections.length && sections[0]!.beatIndex < countIn) sections[0]!.beatIndex = countIn;
  const sideAt = (ms: number): Side => {
    let side: Side = DEFAULT_SIDE;
    for (const s of sorted) if (s.t <= ms) side = s.side;
    return side;
  };
  const dynamicsIR: DynamicsEvent[] = dynamics.map((d) => ({ beginBeat: beatAt(d.t), endBeat: beatAt(d.endT), kind: d.kind, side: d.side ?? sideAt(d.t) }));
  // one cue per beat, as in the game: of two that share their nearest beat the first stays
  const cuesIR: CueEvent[] = [];
  for (const c of [...cues].sort((a, b) => a.t - b.t)) {
    const beatIndex = Math.max(countIn, beatAt(c.t));
    if (cuesIR[cuesIR.length - 1]?.beatIndex !== beatIndex) cuesIR.push({ beatIndex, instrument: c.instrument });
  }
  if (maxErr > 0.001) throw new ConversionError(`quantization error ${(maxErr * 1000).toFixed(3)} ms exceeds 1 ms`);
  for (const e of events) if (e.beatIndex < countIn) throw new ConversionError(`event at ${e.timeSec}s falls inside the count-in`);

  const totalDurationSec = leadInSec + audioDurationSec + tailSec;
  const lastEvent = events.length ? events[events.length - 1]!.timeSec : leadInSec;
  const applauseTimeSec = f32(Math.max(lastEvent + 0.5, leadInSec + audioDurationSec - 0.25));
  return {
    profile: profile.id,
    bpm,
    leadInSec,
    countInBeats: countIn,
    beats,
    events,
    sections,
    dynamics: dynamicsIR,
    cues: cuesIR,
    audioDurationSec,
    totalDurationSec,
    applauseTimeSec,
    maxQuantizationErrorSec: maxErr,
  };
}

/** Plain ScoreAsset field values derived from the IR (no engine types). */
export interface ScoreData {
  beats: number[];
  numInitialBeatsToSkip: number;
  applauseTime: number;
  scoreBeats: Array<{ beatIndex: number; tokens: number[]; tokenType: number }>;
}

export function toScoreData(ir: ChartIR): ScoreData {
  return {
    beats: ir.beats,
    numInitialBeatsToSkip: ir.countInBeats,
    applauseTime: ir.applauseTimeSec,
    scoreBeats: ir.events.map((e) => ({ beatIndex: e.beatIndex, tokens: e.tokens, tokenType: e.tokenType })),
  };
}
