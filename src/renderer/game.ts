import type { GameOverview, Result } from "../shared/api";
import { DEFAULT_ENSEMBLE } from "../core/ensemble";
import { nextStep, whyNot, type GameAction } from "../core/game-steps";
import { performerPicker } from "./performers";
import { $, el, toast } from "./ui";

const COMPAT_LABEL: Record<string, [string, string]> = {
  NOT_FOUND: ["game not found", "bad"],
  INCOMPATIBLE_BUILD: ["unsupported build (game updated?)", "bad"],
  COMPATIBLE_STATIC: ["supported build, partly verified in VR", "ok"],
  IN_GAME_VERIFIED: ["verified in game", "ok"],
};

const MOD_LABEL: Record<string, [string, string]> = {
  NOT_INSTALLED: ["not installed", "muted"],
  INSTALLED: ["installed", "ok"],
  INSTALLED_STALE: ["installed for an older game build", "bad"],
  MISSING: ["file missing from the game", "bad"],
  MODIFIED: ["file changed outside the app", "bad"],
  FOREIGN: ["a foreign file has our name", "bad"],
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

/** The button of each action; the "next step" presses the same one, so every question and limit stays the same. */
const BUTTON: Record<Exclude<GameAction, "mods">, string> = { detect: "#g-detect", rebuild: "#g-rebuild", install: "#g-install", launch: "#g-launch", repair: "#g-repair", restore: "#g-restore", remove: "#g-remove", diag: "#g-diag" };
const NEXT_LABEL: Record<GameAction, string> = { detect: "Detect Game", rebuild: "Rebuild Custom Songs", install: "Install to Maestro", launch: "Launch Maestro", repair: "Repair Installation", restore: "Restore Previous Version", remove: "Remove Custom Songs Mod", diag: "Collect Diagnostics", mods: "Open Mod Manager" };

export class GameView {
  private data: GameOverview | null = null;
  private busy = false;
  /** Set by index.ts: shows the Mod Manager. */
  onMods?: () => void;

  init(): void {
    $("#g-next-btn").onclick = () => {
      const a = this.data && nextStep(this.data).action;
      if (a === "mods") this.onMods?.();
      else if (a) $(BUTTON[a]).click();
    };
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

  /** Switches the buttons, and says under each one that is off what it is waiting for. */
  private setButtons(): void {
    const d = this.data;
    for (const [a, id] of Object.entries(BUTTON) as Array<[Exclude<GameAction, "mods">, string]>) {
      const why = d ? whyNot(d, a) : "";
      const b = $<HTMLButtonElement>(id);
      b.disabled = this.busy || !!why;
      b.title = why && `Not now: ${why}`;
      const note = document.querySelector(`${id}-why`);
      if (note) note.textContent = why && `${note.closest(".care") ? "Not now" : b.textContent}: ${why}.`; // below, each button has a note of its own
    }
    const n = d && nextStep(d), next = $<HTMLButtonElement>("#g-next-btn");
    if (!n) return;
    $("#g-next").dataset.tone = n.tone;
    $("#g-next-title").textContent = n.title;
    $("#g-next-text").textContent = n.text;
    next.hidden = !n.action;
    next.textContent = n.action ? NEXT_LABEL[n.action] : "";
    next.disabled = this.busy;
  }

  private render(): void {
    const d = this.data!;
    const st = d.status;
    $("#g-root").textContent = d.gameRoot || "no folder set";
    $("#g-root").title = d.gameRoot;
    const badge = ([text, tone]: [string, string]) => el("span", { class: `badge ${tone}` }, text);
    $("#g-compat").replaceChildren(badge(COMPAT_LABEL[st?.compat ?? "NOT_FOUND"]!));
    $("#g-build").textContent = st?.fingerprint ? `Steam build ${st.fingerprint.steamBuildId ?? "?"} · ${st.fingerprint.engineMarker ?? ""}` : "";
    $("#g-build").title = st?.fingerprint ? `exe SHA-256 ${st.fingerprint.exeSha256}` : "";
    $("#g-running").textContent = st?.running ? "Maestro is running: close it before making changes" : "";
    $("#g-ffmpeg").textContent = d.ffmpeg ? "" : "ffmpeg is not on PATH: audio cannot be converted.";
    const b = d.lastBuild, inGame = !!b?.ok && st?.mod.state === "INSTALLED" && st.mod.sha256 === b.pakSha256;
    $("#g-pak").replaceChildren(badge(d.building ? ["building…", "warn"] : d.buildPending ? ["songs changed since the last build", "warn"] : !b ? ["not built yet", "muted"] : !b.ok ? ["the last build failed", "bad"] : ["built and up to date", "ok"]));
    $("#g-notice").textContent = b && !b.ok && !d.buildPending ? b.error ?? "" : b?.ok && !d.buildPending && !inGame ? "This build is not in the game yet." : "";
    $("#g-mod").replaceChildren(badge(MOD_LABEL[st?.mod.state ?? "NOT_INSTALLED"]!));
    $("#g-mod").title = st?.mod.sha256 ? `SHA-256 ${st.mod.sha256}` : "";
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
        cb.setAttribute("aria-label", `${s.title} in the pak`);
        if (cb.disabled) cb.title = s.valid ? "The song has no audio yet" : "The song package is damaged";
        return el("tr", {}, el("td", {}, cb), el("td", { class: "song" }, el("b", {}, s.title), el("span", { class: "muted small mono" }, s.id)), el("td", { class: "num" }, s.version), el("td", {}, performerPicker(d.ensembles[s.id] ?? DEFAULT_ENSEMBLE, (e) => void this.run(() => window.mcs.gameSetEnsemble(s.id, e)))), el("td", {}, el("span", { class: `badge ${sc}` }, sl), ...(s.reason ? [el("div", { class: "muted small" }, s.reason)] : [])));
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
