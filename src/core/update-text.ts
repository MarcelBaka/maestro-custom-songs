import type { UpdateStatus } from "../shared/api";

/** What the header says about updates. The text is always short; the reason of a failure is in `detail`. */
export interface UpdateView {
  text: string;
  detail: string;
  /** Label of the button, or empty when there is nothing to press. */
  button: string;
  action: "check" | "download" | "install" | null;
  primary: boolean;
}

/** Turns an updater error into a sentence for people; file paths and stack traces stay in the log. */
export function updateProblem(message: string): string {
  if (/ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|net::|network/i.test(message)) return "there is no connection to GitHub";
  if (/\b(401|403|404)\b|Not Found|authentication/i.test(message)) return "the releases cannot be reached on GitHub";
  if (/ENOENT|app-update\.yml/i.test(message)) return "this copy of the app cannot update itself; get the installer from GitHub";
  if (/sha512|checksum|signature/i.test(message)) return "the downloaded file is damaged; try again";
  return "something went wrong while checking; try again later";
}

export function updateView(s: UpdateStatus): UpdateView {
  const view = (text: string, button = "", action: UpdateView["action"] = null, primary = false, detail = ""): UpdateView => ({ text, detail, button, action, primary });
  const v = `v${s.version}`;
  switch (s.state) {
    case "unsupported": return view(v, "", null, false, "This copy does not update itself. The installed app does.");
    case "checking": return view(`${v} · checking…`);
    case "available": return view(`Version ${s.latest} is available`, "Download update", "download", true);
    case "downloading": return view(`Downloading ${s.latest ?? "the update"}… ${s.percent ?? 0}%`);
    case "ready": return view(`Version ${s.latest} is ready`, "Restart and install", "install", true);
    case "current": return view(`${v} · up to date`, "Check again", "check");
    case "error": return view(`${v} · update check failed`, "Try again", "check", false, `Cannot check for updates: ${s.error ?? "unknown reason"}.`);
    default: return view(v, "Check for updates", "check");
  }
}
