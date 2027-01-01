import { updateView } from "../core/update-text";
import type { UpdateStatus } from "../shared/api";
import { $, toast } from "./ui";

/** The header's update corner: version, "Check for updates", then Download / Restart and install when there is one. */
export function initUpdates(): void {
  const text = $("#update-text"), btn = $<HTMLButtonElement>("#btn-update");
  let last: UpdateStatus["state"] | null = null;
  let asked = false; // a failed check is only announced when the user asked for it, not at every start without network
  const show = (s: UpdateStatus) => {
    const v = updateView(s);
    text.textContent = v.text;
    text.title = v.detail;
    btn.hidden = !v.button;
    btn.textContent = v.button;
    btn.className = v.primary ? "primary" : "";
    btn.onclick = () => {
      if (v.action === "check") {
        asked = true;
        void window.mcs.checkForUpdates();
      } else if (v.action === "download") {
        asked = true;
        void window.mcs.downloadUpdate();
      } else if (v.action === "install") void window.mcs.installUpdate();
    };
    if (s.state === "available" && last !== "available") toast(`Version ${s.latest} is available — use “Download update” in the top bar`);
    if (s.state === "error" && asked) toast(v.detail, "warn");
    if (s.state === "error" || s.state === "current") asked = false;
    last = s.state;
  };
  window.mcs.onUpdateStatus(show);
  void window.mcs.updateStatus().then(show);
}
