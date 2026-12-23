import type { GameOverview, Result } from "../shared/api";
import { DEFAULT_ENSEMBLE } from "../core/ensemble";
import { performerPicker } from "./performers";
import { $, button, el, toast } from "./ui";

const COMPAT_LABEL: Record<string, [string, string]> = {
  NOT_FOUND: ["game not found", "bad"],
  INCOMPATIBLE_BUILD: ["unsupported build (game updated?)", "bad"],
  COMPATIBLE_STATIC: ["partly verified in VR — songs, audio, gestures, circles and long lines work; removal not tested yet", "warn"],
  IN_GAME_VERIFIED: ["verified in game", "ok"],
};

const MOD_LABEL: Record<string, [string, string]> = {
  NOT_INSTALLED: ["not installed", "muted"],
  INSTALLED: ["installed", "ok"],
  INSTALLED_STALE: ["installed for an older game build — rebuild or remove", "bad"],
  MISSING: ["file missing from the game — use Repair Installation", "bad"],
  MODIFIED: ["file changed outside the app — it will not be overwritten", "bad"],
  FOREIGN: ["~mods holds a foreign file with this name — it will not be overwritten", "bad"],
};

const SONG_LABEL: Record<string, [string, string]> = {
  NOT_SUPPORTED: ["not supported", "bad"],
  NEEDS_AUDIO: ["needs audio", "warn"],
  DISABLED: ["disabled", "muted"],
  PENDING_BUILD: ["waiting for rebuild", "warn"],
  BUILD_FAILED: ["build failed", "bad"],
  BUILT: ["built", "ok"],
  DEPLOYED: ["in game (not verified)", "ok"],
  IN_GAME_VERIFIED: ["verified in game", "ok"],
};

export class GameView {
  private data: GameOverview | null = null;
  private busy = false;

  init(): void {
    $("#g-detect").onclick = () => this.run(async () => {
      const r = await window.mcs.gameDetect();
      if (r.ok) toast(r.value.found.length ? `Found Maestro: ${r.value.found[0]!.installDir}` : "Maestro was not found in your Steam libraries — choose the folder manually", r.value.found.length ? "info" : "warn");
      return r;
    });
    $("#g-choose").onclick = () => this.run(() => window.mcs.gameChooseFolder());
    $("#g-rebuild").onclick = () => this.run(() => window.mcs.gameRebuild(), "Pak rebuilt");
    $("#g-install").onclick = () => this.run(() => window.mcs.gameInstall(), "Installed to Maestro. The changes load the next time the game starts.");
    $("#g-launch").onclick = () => this.run(() => window.mcs.gameLaunch(), "Launching Maestro through Steam…");
    $("#g-repair").onclick = () => this.run(async () => {
      const r = await window.mcs.gameRepair();
      if (r.ok) toast(`Repair: ${r.value.action}`);
      return r;
    });
    $("#g-restore").onclick = () => this.run(() => window.mcs.gameRestore(), "Restored the previous version of the pak");
    $("#g-remove").onclick = () => this.run(() => window.mcs.gameUninstall(), "Mod removed from Maestro — the game returns to its original song list on the next start");
    $("#g-logs").onclick = () => void this.toggleLogs();
    $("#g-logs-folder").onclick = () => void window.mcs.gameOpenLogsFolder();
    $("#g-diag").onclick = () => this.run(async () => {
      const r = await window.mcs.gameDiagnostics();
      if (r.ok) toast(`Saved diagnostics: ${r.value}`);
      return r;
    });
    $<HTMLInputElement>("#g-auto").onchange = (e) => this.run(() => window.mcs.gameSetOptions({ autoRebuild: (e.target as HTMLInputElement).checked }));
    $<HTMLSelectElement>("#g-orchestra").onchange = (e) => this.run(() => window.mcs.gameSetOptions({ orchestraMode: (e.target as HTMLSelectElement).value as GameOverview["orchestraMode"] }));
    window.mcs.onGameProgress((p) => {
      $("#g-progress").hidden = false;
      $<HTMLProgressElement>("#g-progress-bar").max = Math.max(1, p.total);
      $<HTMLProgressElement>("#g-progress-bar").value = p.done;
      $("#g-progress-text").textContent = `${p.step} (${p.done}/${p.total})`;
    });
  }

  async refresh(): Promise<void> {
    const r = await window.mcs.gameOverview();
    if (!r.ok) return toast(r.error, "error");
    this.data = r.value;
    this.render();
  }

  private async run<T>(fn: () => Promise<Result<T>>, okMsg?: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    document.body.classList.add("busy");
    this.setButtons();
    try {
      const r = await fn();
      if (!r.ok) {
        if (r.error !== "Cancelled") toast(r.code ? `${r.error} (${r.code})` : r.error, "error");
      } else if (okMsg && r.value !== null) toast(okMsg);
    } finally {
      this.busy = false;
      document.body.classList.remove("busy");
      $("#g-progress").hidden = true;
      await this.refresh();
    }
  }

  private setButtons(): void {
    const d = this.data;
    const st = d?.status;
    const compatible = st?.compat === "COMPATIBLE_STATIC" || st?.compat === "IN_GAME_VERIFIED";
    const running = !!st?.running;
    const ours = st && ["INSTALLED", "INSTALLED_STALE", "MISSING"].includes(st.mod.state);
    const disable = (id: string, off: boolean) => ($<HTMLButtonElement>(id).disabled = this.busy || off);
    disable("#g-rebuild", !compatible || !d?.ffmpeg);
    disable("#g-install", !compatible || running || !d?.ffmpeg);
    disable("#g-launch", !st || st.compat === "NOT_FOUND" || running);
    disable("#g-repair", !st || running);
    disable("#g-restore", !st || running || !(st.backups.some((b) => !b.current)));
    disable("#g-remove", !ours || running);
    disable("#g-diag", !st);
  }

  private render(): void {
    const d = this.data!;
    const st = d.status;
    $("#g-root").textContent = d.gameRoot || "not set";
    const [cl, cc] = COMPAT_LABEL[st?.compat ?? "NOT_FOUND"]!;
    $("#g-compat").replaceChildren(el("span", { class: `badge ${cc}` }, cl));
    $("#g-build").textContent = st?.fingerprint ? `Steam build ${st.fingerprint.steamBuildId ?? "?"} · ${st.fingerprint.engineMarker ?? ""} · exe ${st.fingerprint.exeSha256.slice(0, 12)}…` : "";
    $("#g-running").textContent = st?.running ? "Maestro is running — close the game before making changes" : "";
    $("#g-ffmpeg").textContent = d.ffmpeg ? "" : "ffmpeg is not on PATH — audio cannot be converted (install ffmpeg).";
    const [ml, mc] = MOD_LABEL[st?.mod.state ?? "NOT_INSTALLED"]!;
    $("#g-mod").replaceChildren(el("span", { class: `badge ${mc}` }, ml), st?.mod.sha256 ? el("span", { class: "muted mono" }, ` ${st.mod.sha256.slice(0, 16)}…`) : "");
    const stale = d.lastBuild?.ok && st?.mod.state === "INSTALLED" && st.mod.sha256 !== d.lastBuild.pakSha256;
    $("#g-notice").textContent = d.building
      ? "Building the pak…"
      : d.buildPending
        ? "Songs changed since the last pak — use Rebuild Custom Songs."
        : stale
          ? "The built pak differs from the installed one — use Install to Maestro, then restart the game."
          : d.lastBuild && !d.lastBuild.ok
            ? `The last build failed: ${d.lastBuild.error ?? ""}`
            : "";
    $("#g-conflicts").replaceChildren(...(st?.conflicts ?? []).map((c) => el("li", { class: c.kind === "unreadable" ? "warn" : "bad" }, `${c.pak}: ${c.detail}`)));
    $<HTMLInputElement>("#g-auto").checked = d.autoRebuild;
    $<HTMLSelectElement>("#g-orchestra").value = d.orchestraMode;
    $("#g-songs").replaceChildren(
      ...d.songs.map((s) => {
        const cb = el("input", { type: "checkbox" });
        cb.checked = s.enabled;
        cb.disabled = !s.valid || !s.hasAudio;
        cb.onchange = () => this.run(() => window.mcs.gameSetSongEnabled(s.id, cb.checked));
        const [sl, sc] = SONG_LABEL[s.state]!;
        return el("tr", {}, el("td", {}, cb), el("td", {}, s.title), el("td", { class: "mono" }, s.id), el("td", {}, s.version), el("td", {}, performerPicker(d.ensembles[s.id] ?? DEFAULT_ENSEMBLE, (e) => void this.run(() => window.mcs.gameSetEnsemble(s.id, e)))), el("td", {}, el("span", { class: `badge ${sc}`, title: s.reason ?? "" }, sl)), el("td", { class: "muted" }, s.reason ?? ""));
      }),
    );
    $("#g-songs-empty").hidden = d.songs.length > 0;
    this.setButtons();
  }

  private async toggleLogs(): Promise<void> {
    const box = $("#g-logs-box");
    if (!box.hidden) {
      box.hidden = true;
      return;
    }
    const r = await window.mcs.gameLogs();
    if (!r.ok) return toast(r.error, "error");
    $("#g-logs-text").textContent = r.value.entries.length
      ? r.value.entries.map((e) => `${e.at}  ${e.level.toUpperCase().padEnd(5)} ${e.event}${e.detail === undefined ? "" : "  " + JSON.stringify(e.detail)}`).join("\n")
      : "No entries.";
    $("#g-logs-file").textContent = r.value.file;
    box.hidden = false;
  }
}
