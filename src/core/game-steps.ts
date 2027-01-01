import type { GameOverview } from "../shared/api";

export type GameAction = "detect" | "rebuild" | "install" | "launch" | "repair" | "restore" | "remove" | "diag" | "mods";

export interface NextStep {
  tone: "ok" | "todo" | "blocked";
  title: string;
  text: string;
  /** The button that does it; null when the user has to do something outside this screen. */
  action: GameAction | null;
}

type Status = NonNullable<GameOverview["status"]>;
const compatible = (s: Status | null) => s?.compat === "COMPATIBLE_STATIC" || s?.compat === "IN_GAME_VERIFIED";
/** Conflicts that make the installer refuse; an unreadable pak is only a warning. */
const clashes = (s: Status) => s.conflicts.filter((c) => c.kind !== "unreadable");

/**
 * Why an action cannot be used now, in the user's words; empty when it can. Follows the installer's own rules, so a
 * button that is on does not end in a refusal the app could have foreseen.
 */
export function whyNot(d: GameOverview, a: GameAction): string {
  const s = d.status, found = !!s && s.compat !== "NOT_FOUND";
  const running = s?.running ? "close Maestro first" : "";
  const build = !found ? "find the game first" : !compatible(s) ? "this Maestro build is not supported yet" : !d.ffmpeg ? "ffmpeg is missing (it converts the audio)" : "";
  switch (a) {
    case "rebuild": return build;
    case "install": {
      if (build || running) return build || running;
      if (s!.mod.state === "FOREIGN") return "another mod uses the same file name; it is never overwritten";
      if (s!.mod.state === "MODIFIED") return "the installed file was changed outside the app; it is never overwritten";
      return clashes(s!).length ? `another mod changes the same parts of the game: ${clashes(s!).map((c) => c.pak).join(", ")}` : "";
    }
    case "launch": return !found ? "find the game first" : s!.running ? "Maestro is already running" : "";
    case "repair": return !s ? "find the game first" : running;
    case "restore": return !s ? "find the game first" : running || (s.backups.some((b) => !b.current) ? "" : "there is no earlier version yet");
    case "remove": return !s ? "find the game first" : running || (["INSTALLED", "INSTALLED_STALE", "MISSING"].includes(s.mod.state) ? "" : s.mod.state === "NOT_INSTALLED" ? "the mod is not installed" : "the file in the game is not ours");
    case "diag": return s ? "" : "find the game first";
    default: return "";
  }
}

/** The one thing to do next on the way from an edited song to playing it in the headset. */
export function nextStep(d: GameOverview): NextStep {
  const s = d.status;
  if (!s || s.compat === "NOT_FOUND") return { tone: "todo", title: "Find your Maestro", text: d.gameRoot ? "There is no Maestro in the folder that was set. Detect it again, or choose the folder." : "The app looks through your Steam libraries. Nothing in the game is changed.", action: "detect" };
  const ours = ["INSTALLED", "INSTALLED_STALE", "MISSING"].includes(s.mod.state);
  if (!compatible(s)) return { tone: "blocked", title: "This Maestro build is not supported", text: `The game was probably updated by Steam. Songs cannot be built for it until this app is updated${ours ? "; if the game misbehaves, remove the mod until then" : ""}.`, action: ours && !s.running ? "remove" : null };
  const playable = d.songs.filter((x) => x.enabled && x.valid && x.hasAudio).length;
  const upToDate = !d.buildPending && !!d.lastBuild?.ok && s.mod.state === "INSTALLED" && s.mod.sha256 === d.lastBuild.pakSha256;
  if (upToDate) return s.running ? { tone: "ok", title: "Your songs are in the running game", text: "Close Maestro before you change anything here.", action: null } : { tone: "ok", title: "Your songs are in the game", text: "Start Maestro; they are in the normal song list.", action: "launch" };
  if (d.building) return { tone: "todo", title: "Building the game file", text: "This takes a few seconds per song.", action: null };
  if (s.mod.state === "FOREIGN" || s.mod.state === "MODIFIED") return { tone: "blocked", title: "A file is in the way", text: `${s.mod.state === "FOREIGN" ? "Another mod uses our file name" : "Our file in the game was changed outside the app"}, and it is never overwritten. Delete it yourself if you do not need it: ${s.mod.path}`, action: null };
  if (clashes(s).length) return { tone: "blocked", title: "Another mod is in conflict", text: `It changes the same parts of the game as this app: ${clashes(s).map((c) => c.pak).join(", ")}. Remove it to install your songs.`, action: null };
  if (!d.ffmpeg) return { tone: "blocked", title: "Install ffmpeg", text: "The app needs it on your PATH to convert the audio for the game. Restart the app afterwards.", action: null };
  if (!playable) return { tone: "todo", title: "Add a song", text: d.songs.length ? "No song here is switched on, valid and complete with audio." : "Install a song, or export one from the editor and install its ZIP.", action: "mods" };
  if (s.mod.state === "MISSING" && !d.buildPending) return { tone: "todo", title: "The mod file is missing from the game", text: s.running ? "Close Maestro, then repair it from the copy the app keeps." : "Steam may have removed it. Repair puts it back from the copy the app keeps.", action: s.running ? null : "repair" };
  const failed = d.lastBuild && !d.lastBuild.ok && !d.buildPending;
  const oldBuild = s.mod.state === "INSTALLED_STALE" && s.mod.sha256 === d.lastBuild?.pakSha256;
  if (failed) return { tone: "blocked", title: "The last build failed", text: d.lastBuild!.error || "Look at the songs below and the log.", action: "rebuild" };
  if (d.buildPending || !d.lastBuild || oldBuild) return { tone: "todo", title: oldBuild && !d.buildPending ? "Build again for the updated game" : "Build the game file", text: d.lastBuild ? "Songs or performers changed since the last build." : `${playable} song${playable === 1 ? " is" : "s are"} ready. This only makes a file; the game is not touched yet.`, action: "rebuild" };
  return { tone: "todo", title: "Install to Maestro", text: s.running ? "Close Maestro first. The new file loads the next time the game starts." : "The new file is built. The previous version is kept, and the game's own files are never changed.", action: s.running ? null : "install" };
}
