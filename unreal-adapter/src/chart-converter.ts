/**
 * Converts one beatmap (format v1, unchanged) into a neutral chart IR and then into ScoreAsset data.
 *
 * Time model: beatmap note `t` is milliseconds from the start of the song's audio file (the editor's
 * snapMs already includes offsetMs — it is NOT added again). The generated audio gets
 * `leadInSec` of silence in front, so every time in the IR is `leadInSec + t/1000` seconds.
 * Each note gets its own exact entry in Beats, so quantization error is zero by construction.
 */
import type { Beatmap, Note } from "../../src/core/types";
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

export interface ChartIR {
  profile: string;
  bpm: number;
  leadInSec: number;
  countInBeats: number;
  /** Strictly increasing, float32-exact seconds from the start of the generated audio. */
  beats: number[];
  events: ChartEvent[];
  audioDurationSec: number;
  totalDurationSec: number;
  applauseTimeSec: number;
  /** Largest |beats[event.beatIndex] − target| in seconds (should be < 0.001). */
  maxQuantizationErrorSec: number;
}

export interface ConvertOptions {
  /** Silence after the song, in seconds. */
  tailSec?: number;
}

const f32 = Math.fround;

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
    if (g.length > profile.maxTokensPerBeat) problems.push(`${g.length} simultaneous notes at ${t} ms; profile ${profile.id} allows ${profile.maxTokensPerBeat}`);
  }
  if (problems.length) throw new ConversionError("beatmap cannot be converted", problems);

  // ---- beat grid: count-in, the song's own grid, every note time
  const times: number[] = [];
  for (let k = 0; k < countIn; k++) times.push(k * beatSec);
  const firstJ = Math.ceil(-offsetMs / 1000 / beatSec);
  for (let j = firstJ; ; j++) {
    const songSec = offsetMs / 1000 + j * beatSec;
    if (songSec > audioDurationSec + 1e-9) break;
    if (songSec >= 0) times.push(leadInSec + songSec);
  }
  const noteTimes = [...groups.keys()].sort((a, b) => a - b).map((t) => leadInSec + t / 1000);
  times.push(...noteTimes);
  const beats: number[] = [];
  for (const t of times.map(f32).sort((a, b) => a - b)) {
    if (!beats.length || t - beats[beats.length - 1]! > 1e-4) beats.push(t);
  }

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
    events.push({ beatIndex: cursor, timeSec: beats[cursor]!, tokens: g.map((n) => laneToToken(profile, n.lane)), tokenType: profile.tokenTypeNormal, notes: g.map((n) => ({ t: n.t, lane: n.lane })) });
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
