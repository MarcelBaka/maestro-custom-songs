import type { GameOverview, Result } from "../shared/api";
import { $, button, el, toast } from "./ui";

const COMPAT_LABEL: Record<string, [string, string]> = {
  NOT_FOUND: ["nie znaleziono gry", "bad"],
  INCOMPATIBLE_BUILD: ["nieobsługiwany build (gra zaktualizowana?)", "bad"],
  COMPATIBLE_STATIC: ["zgodny statycznie — niezweryfikowany w VR", "warn"],
  IN_GAME_VERIFIED: ["zweryfikowany w grze", "ok"],
};

const MOD_LABEL: Record<string, [string, string]> = {
  NOT_INSTALLED: ["nie zainstalowany", "muted"],
  INSTALLED: ["zainstalowany", "ok"],
  INSTALLED_STALE: ["zainstalowany dla starszego buildu gry — przebuduj lub usuń", "bad"],
  MISSING: ["brak pliku w grze — użyj Repair Installation", "bad"],
  MODIFIED: ["plik zmieniony poza aplikacją — nie zostanie nadpisany", "bad"],
  FOREIGN: ["w ~mods jest obcy plik o tej nazwie — nie zostanie nadpisany", "bad"],
};

const SONG_LABEL: Record<string, [string, string]> = {
  NOT_SUPPORTED: ["nieobsługiwany", "bad"],
  NEEDS_AUDIO: ["wymaga audio", "warn"],
  DISABLED: ["wyłączony", "muted"],
  PENDING_BUILD: ["czeka na przebudowę", "warn"],
  BUILD_FAILED: ["błąd budowania", "bad"],
  BUILT: ["zbudowany", "ok"],
  DEPLOYED: ["w grze (niezweryfikowany)", "ok"],
  IN_GAME_VERIFIED: ["zweryfikowany w grze", "ok"],
};

export class GameView {
  private data: GameOverview | null = null;
  private busy = false;

  init(): void {
    $("#g-detect").onclick = () => this.run(async () => {
      const r = await window.mcs.gameDetect();
      if (r.ok) toast(r.value.found.length ? `Znaleziono Maestro: ${r.value.found[0]!.installDir}` : "Nie znaleziono Maestro w bibliotekach Steam — wskaż folder ręcznie", r.value.found.length ? "info" : "warn");
      return r;
    });
    $("#g-choose").onclick = () => this.run(() => window.mcs.gameChooseFolder());
    $("#g-rebuild").onclick = () => this.run(() => window.mcs.gameRebuild(), "Paczka przebudowana");
    $("#g-install").onclick = () => this.run(() => window.mcs.gameInstall(), "Zainstalowano w Maestro. Zmiany wczytają się przy następnym uruchomieniu gry.");
    $("#g-launch").onclick = () => this.run(() => window.mcs.gameLaunch(), "Uruchamianie Maestro przez Steam…");
    $("#g-repair").onclick = () => this.run(async () => {
      const r = await window.mcs.gameRepair();
      if (r.ok) toast(`Naprawa: ${r.value.action}`);
      return r;
    });
    $("#g-restore").onclick = () => this.run(() => window.mcs.gameRestore(), "Przywrócono poprzednią wersję paczki");
    $("#g-remove").onclick = () => this.run(() => window.mcs.gameUninstall(), "Mod usunięty z Maestro — gra wróci do oryginalnego katalogu po ponownym uruchomieniu");
    $("#g-logs").onclick = () => void this.toggleLogs();
    $("#g-logs-folder").onclick = () => void window.mcs.gameOpenLogsFolder();
    $("#g-diag").onclick = () => this.run(async () => {
      const r = await window.mcs.gameDiagnostics();
      if (r.ok) toast(`Zapisano diagnostykę: ${r.value}`);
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
        if (r.error !== "Anulowano") toast(r.code ? `${r.error} (${r.code})` : r.error, "error");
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
    $("#g-root").textContent = d.gameRoot || "nie ustawiono";
    const [cl, cc] = COMPAT_LABEL[st?.compat ?? "NOT_FOUND"]!;
    $("#g-compat").replaceChildren(el("span", { class: `badge ${cc}` }, cl));
    $("#g-build").textContent = st?.fingerprint ? `Steam build ${st.fingerprint.steamBuildId ?? "?"} · ${st.fingerprint.engineMarker ?? ""} · exe ${st.fingerprint.exeSha256.slice(0, 12)}…` : "";
    $("#g-running").textContent = st?.running ? "Maestro jest uruchomione — zamknij grę przed zmianami" : "";
    $("#g-ffmpeg").textContent = d.ffmpeg ? "" : "Brak ffmpeg w PATH — konwersja audio niemożliwa (zainstaluj ffmpeg).";
    const [ml, mc] = MOD_LABEL[st?.mod.state ?? "NOT_INSTALLED"]!;
    $("#g-mod").replaceChildren(el("span", { class: `badge ${mc}` }, ml), st?.mod.sha256 ? el("span", { class: "muted mono" }, ` ${st.mod.sha256.slice(0, 16)}…`) : "");
    const stale = d.lastBuild?.ok && st?.mod.state === "INSTALLED" && st.mod.sha256 !== d.lastBuild.pakSha256;
    $("#g-notice").textContent = d.building
      ? "Trwa budowanie paczki…"
      : d.buildPending
        ? "Utwory zmieniły się od ostatniej paczki — użyj Rebuild Custom Songs."
        : stale
          ? "Zbudowana paczka różni się od zainstalowanej — użyj Install to Maestro, a potem uruchom grę ponownie."
          : d.lastBuild && !d.lastBuild.ok
            ? `Ostatnie budowanie nie powiodło się: ${d.lastBuild.error ?? ""}`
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
        return el("tr", {}, el("td", {}, cb), el("td", {}, s.title), el("td", { class: "mono" }, s.id), el("td", {}, s.version), el("td", {}, el("span", { class: `badge ${sc}`, title: s.reason ?? "" }, sl)), el("td", { class: "muted" }, s.reason ?? ""));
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
      : "Brak wpisów.";
    $("#g-logs-file").textContent = r.value.file;
    box.hidden = false;
  }
}
