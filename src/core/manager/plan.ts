import type { IndexSong } from "../types";
import { compareSemver } from "./semver";

/** How this app relates to a folder in CustomSongs/ (SPEC §5.3). */
export type Ownership = "managed" | "manual" | "uncertain";

/** The part of an installed song an update plan needs (browser-safe, no Node APIs). */
export interface InstalledForPlan {
  version: string;
  valid: boolean;
  hasAudio: boolean;
  audioSha256?: string;
  /** Names the recording the map was made with when the user added a different file (SPEC §5.5). */
  receipt?: { packageAudio?: { sha256: string } };
  ownership: Ownership;
}

export interface UpdatePlan {
  version: string;
  variant: "full" | "noaudio";
  /**
   * True when the new release ships without audio, the installed version is playable and its audio
   * has a different SHA-256: the user has to point at the new audio before the swap (SPEC §5.4). A file
   * the user added for the same recording is kept, so it does not count as different (SPEC §5.5).
   */
  audioRequired: boolean;
}

/** Variant used for updates: the full package when the index has one, otherwise the no-audio package. */
export function updateVariant(entry: IndexSong): "full" | "noaudio" {
  return entry.packages.some((p) => p.variant === "full") ? "full" : "noaudio";
}

export function planUpdate(entry: IndexSong | undefined, installed: InstalledForPlan | undefined): UpdatePlan | undefined {
  if (!entry || !installed || installed.ownership !== "managed" || installed.version === "?") return undefined;
  if (compareSemver(entry.version, installed.version) <= 0) return undefined;
  const variant = updateVariant(entry);
  const playable = installed.valid && installed.hasAudio;
  const sameRecording = installed.audioSha256 === entry.audioSha256 || installed.receipt?.packageAudio?.sha256 === entry.audioSha256;
  return { version: entry.version, variant, audioRequired: variant === "noaudio" && playable && !sameRecording };
}
