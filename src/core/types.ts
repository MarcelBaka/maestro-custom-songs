export type NoteType = "tap" | "hold";

export interface Note {
  t: number;
  lane: number;
  type: NoteType;
  durationMs?: number;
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
export const LANES = 4;
