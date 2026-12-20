import type { UpdateStatus } from "../shared/api";
import { $, toast } from "./ui";

/** The header's update corner: version, "Check for updates", then Download / Restart and install when there is one. */
export function initUpdates(): void {
  const text = $("#update-text");
  const btn = $<HTMLButtonElement>("#btn-update");
  let last: UpdateStatus["state"] | null = null;
  const show = (s: UpdateStatus) => {
    btn.hidden = false;
    btn.disabled = false;
    btn.className = "secondary";
    switch (s.state) {
      case "unsupported":
        text.textContent = `v${s.version}`;
        btn.hidden = true;
        break;
      case "checking":
        text.textContent = "Checking for updates…";
        btn.hidden = true;
        break;
      case "available":
        text.textContent = `Version ${s.latest} is available`;
        btn.textContent = "Download update";
        btn.className = "primary";
        btn.onclick = () => void window.mcs.downloadUpdate();
        if (last !== "available") toast(`A new version (${s.latest}) is available — use “Download update” in the top bar`);
        break;
      case "downloading":
        text.textContent = `Downloading ${s.latest ?? "the update"}… ${s.percent ?? 0}%`;
        btn.hidden = true;
        break;
      case "ready":
        text.textContent = `Version ${s.latest} is ready`;
        btn.textContent = "Restart and install";
        btn.className = "primary";
        btn.onclick = () => void window.mcs.installUpdate();
        break;
      case "current":
        text.textContent = `v${s.version} — up to date`;
        btn.textContent = "Check again";
        btn.onclick = () => void window.mcs.checkForUpdates();
        break;
      case "error":
        text.textContent = `v${s.version} — can't check for updates: ${s.error ?? "unknown error"}`;
        btn.textContent = "Try again";
        btn.onclick = () => void window.mcs.checkForUpdates();
        break;
      default:
        text.textContent = `v${s.version}`;
        btn.textContent = "Check for updates";
        btn.onclick = () => void window.mcs.checkForUpdates();
    }
    last = s.state;
  };
  window.mcs.onUpdateStatus(show);
  void window.mcs.updateStatus().then(show);
}
