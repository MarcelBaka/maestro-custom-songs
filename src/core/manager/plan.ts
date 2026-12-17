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
  ownership: Ownership;
}

export interface UpdatePlan {
  version: string;
  variant: "full" | "noaudio";
  /**
   * True when the new release ships without audio, the installed version is playable and its audio
   * has a different SHA-256: the user has to point at the new audio before the swap (SPEC §5.4).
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
  return { version: entry.version, variant, audioRequired: variant === "noaudio" && playable && installed.audioSha256 !== entry.audioSha256 };
}
