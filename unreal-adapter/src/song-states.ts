/**
 * Per-song state shown in the app (UNREAL_INTEGRATION.md stage E). A song is "in the game" only when the
 * installed pak is the one built with it; "verified" is reserved for a recorded VR test.
 */
export type SongGameState = "NOT_SUPPORTED" | "NEEDS_AUDIO" | "DISABLED" | "PENDING_BUILD" | "BUILD_FAILED" | "BUILT" | "DEPLOYED" | "IN_GAME_VERIFIED";

export interface SongRow {
  id: string;
  title: string;
  version: string;
  valid: boolean;
  hasAudio: boolean;
  enabled: boolean;
  state: SongGameState;
  reason?: string;
}

export interface LastBuild {
  ok: boolean;
  pakSha256?: string;
  songs: Array<{ id: string; version: string }>;
  checks: Array<{ id: string; ok: boolean; reason?: string }>;
  error?: string;
}

export function songStates(
  installed: Array<{ id: string; title: string; version: string; valid: boolean; hasAudio: boolean; problems: string[] }>,
  opts: { disabled: string[]; pending: boolean; lastBuild?: LastBuild; deployedSha?: string; verifiedSongs?: string[] },
): SongRow[] {
  const disabled = new Set(opts.disabled);
  return installed.map((s) => {
    const base = { id: s.id, title: s.title, version: s.version, valid: s.valid, hasAudio: s.hasAudio, enabled: !disabled.has(s.id) };
    if (!s.valid) return { ...base, state: "NOT_SUPPORTED", reason: s.problems[0] ?? "invalid package" };
    if (!s.hasAudio) return { ...base, state: "NEEDS_AUDIO", reason: "audio missing — fill it in on the Mods tab" };
    if (disabled.has(s.id)) return { ...base, state: "DISABLED" };
    const check = opts.lastBuild?.checks.find((c) => c.id === s.id);
    if (check && !check.ok) return { ...base, state: "NOT_SUPPORTED", reason: check.reason };
    const inBuild = opts.lastBuild?.ok && opts.lastBuild.songs.some((b) => b.id === s.id && b.version === s.version);
    if (opts.pending || !inBuild) {
      if (opts.lastBuild && !opts.lastBuild.ok && !opts.pending) return { ...base, state: "BUILD_FAILED", reason: opts.lastBuild.error };
      return { ...base, state: "PENDING_BUILD" };
    }
    const deployed = !!opts.deployedSha && opts.deployedSha === opts.lastBuild!.pakSha256;
    if (deployed && opts.verifiedSongs?.includes(s.id)) return { ...base, state: "IN_GAME_VERIFIED" };
    return { ...base, state: deployed ? "DEPLOYED" : "BUILT" };
  });
}
