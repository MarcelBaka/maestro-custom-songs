import type { Cue, Dynamics, Note, SideChange, Timing } from "./types";

export const PROJECT_EXTENSION = ".mcsproj";

export interface ProjectDifficulty {
  id: string;
  name: string;
  level: number;
  notes: Note[];
  /** Optional game elements: which side of the orchestra plays, section dynamics (long lines) and cues (circles). */
  sides?: SideChange[];
  dynamics?: Dynamics[];
  cues?: Cue[];
}

export interface ProjectFile {
  formatVersion: 1;
  meta: {
    id: string;
    title: string;
    artist: string;
    mapper: string;
    version: string;
    description?: string;
    tags?: string[];
  };
  audio: {
    /** Relative to the project file when possible, otherwise absolute. */
    path: string;
    durationMs: number;
    sha256: string;
  } | null;
  timing: Timing;
  difficulties: ProjectDifficulty[];
  /** Optional cover image (PNG or JPEG), stored like the audio path. Added later: older projects have none. */
  cover?: { path: string } | null;
}

export function newProject(): ProjectFile {
  return {
    formatVersion: 1,
    meta: { id: "my-song", title: "New Song", artist: "Unknown", mapper: "Me", version: "1.0.0" },
    audio: null,
    timing: { bpm: 120, offsetMs: 0, snap: 4 },
    difficulties: [{ id: "normal", name: "Normal", level: 5, notes: [] }],
  };
}

export function sortNotes(notes: Note[]): Note[] {
  return [...notes].sort((a, b) => a.t - b.t || a.lane - b.lane);
}

/** Stable, human-diffable serialization: notes sorted, 2-space indent, trailing newline. */
export function serializeProject(p: ProjectFile): string {
  const copy: ProjectFile = {
    ...p,
    difficulties: p.difficulties.map((d) => ({ ...d, notes: sortNotes(d.notes) })),
  };
  return JSON.stringify(copy, null, 2) + "\n";
}

export function parseProject(text: string): ProjectFile {
  const p = JSON.parse(text) as ProjectFile;
  if (p.formatVersion !== 1 || !p.meta || !p.timing || !Array.isArray(p.difficulties)) {
    throw new Error("Unsupported or damaged project file");
  }
  return p;
}

/** Time in ms of a snap tick index for the given timing. */
export function tickToMs(timing: Timing, tick: number): number {
  return timing.offsetMs + (tick * 60000) / timing.bpm / timing.snap;
}

/** Nearest snap tick for a time in ms, returned as integer ms (what is stored in beatmaps). */
export function snapMs(timing: Timing, ms: number): number {
  const tickLen = 60000 / timing.bpm / timing.snap;
  const tick = Math.round((ms - timing.offsetMs) / tickLen);
  return Math.max(0, Math.round(timing.offsetMs + tick * tickLen));
}

export function snapLengthMs(timing: Timing): number {
  return Math.round(60000 / timing.bpm / timing.snap);
}
