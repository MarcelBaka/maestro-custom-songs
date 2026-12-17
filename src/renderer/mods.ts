import { searchIndex } from "../core/manager/search";
import type { IndexResult, InstalledSong } from "../core/manager/modManager";
import { compareSemver } from "../core/manager/semver";
import type { Result } from "../shared/api";
import { $, button, el, toast } from "./ui";

export class ModsView {
  private index: IndexResult | null = null;
  private installed: InstalledSong[] = [];
  private busy = false;

  init(): void {
    $("#btn-refresh-index").onclick = () => this.loadIndex(true);
    $("#btn-install-zip").onclick = () => this.run(() => window.mcs.modsInstallZip(), "Zainstalowano z ZIP");
    $("#mods-search").oninput = () => this.renderIndex();
    $("#btn-songs-root").onclick = async () => {
      const r = await window.mcs.chooseSongsRoot();
      if (r.ok && r.value) {
        $("#songs-root").textContent = r.value.songsRoot;
        await this.loadInstalled();
      }
    };
    $("#btn-save-index-url").onclick = async () => {
      await window.mcs.setSettings({ indexUrl: $<HTMLInputElement>("#index-url").value.trim() });
      await this.loadIndex(true);
    };
    void this.refreshAll();
  }

  async refreshAll(): Promise<void> {
    const s = await window.mcs.getSettings();
    $("#songs-root").textContent = s.songsRoot;
    $<HTMLInputElement>("#index-url").value = s.indexUrl;
    await this.loadInstalled();
    if (s.indexUrl) await this.loadIndex(false);
    else $("#index-status").textContent = "Ustaw adres index.json (repozytorium GitHub), aby przeglądać utwory.";
  }

  private async loadIndex(force: boolean): Promise<void> {
    $("#index-status").textContent = "Pobieranie indeksu…";
    const r = await window.mcs.modsIndex(force);
    if (!r.ok) {
      $("#index-status").textContent = `Błąd indeksu: ${r.error}`;
      return;
    }
    this.index = r.value;
    const src = { network: "z sieci", cache: "z cache", "cache-revalidated": "z cache (sprawdzony ETag)", "cache-offline": "z cache — tryb offline" }[r.value.source];
    $("#index-status").textContent = `${r.value.index.songs.length} utworów · ${src} · ${new Date(r.value.fetchedAt).toLocaleString()}`;
    this.renderIndex();
  }

  private async loadInstalled(): Promise<void> {
    const r = await window.mcs.modsInstalled();
    if (!r.ok) return toast(r.error, "error");
    this.installed = r.value;
    this.renderInstalled();
    this.renderIndex();
  }

  private async run<T>(fn: () => Promise<Result<T>>, okMsg: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    document.body.classList.add("busy");
    try {
      const r = await fn();
      if (!r.ok) {
        if (r.error !== "Anulowano") toast(`${r.error}${r.issues?.length ? ` (${r.issues.map((i) => i.code).join(", ")})` : ""}`, "error");
      } else if (r.value !== null) toast(okMsg);
    } finally {
      this.busy = false;
      document.body.classList.remove("busy");
      await this.loadInstalled();
    }
  }

  private renderIndex(): void {
    const body = $("#index-rows");
    if (!this.index) return body.replaceChildren();
    const songs = searchIndex(this.index.index, $<HTMLInputElement>("#mods-search").value);
    body.replaceChildren(
      ...songs.map((s) => {
        const inst = this.installed.find((i) => i.id === s.id);
        const actions = el("td", { class: "actions" });
        if (!inst) {
          actions.append(button("Instaluj", () => this.run(() => window.mcs.modsInstall(s.id, "full"), `Zainstalowano ${s.title}`)));
          if (s.packages.some((p) => p.variant === "noaudio"))
            actions.append(button("Bez audio", () => this.run(() => window.mcs.modsInstall(s.id, "noaudio"), `Zainstalowano ${s.title} (bez audio)`), "secondary"));
        } else if (compareSemver(s.version, inst.version) > 0) {
          actions.append(button(`Aktualizuj do ${s.version}`, () => this.run(() => window.mcs.modsUpdate(s.id), `Zaktualizowano ${s.title}`)));
        } else actions.append(el("span", { class: "muted" }, "zainstalowany"));
        return el("tr", {}, el("td", {}, s.title), el("td", {}, s.artist), el("td", {}, s.mapper), el("td", {}, s.version), actions);
      }),
    );
  }

  private renderInstalled(): void {
    $("#installed-rows").replaceChildren(
      ...this.installed.map((s) => {
        const actions = el("td", { class: "actions" });
        if (s.valid && !s.hasAudio) actions.append(button("Uzupełnij audio", () => this.run(() => window.mcs.modsFillAudio(s.id), `Dodano audio do ${s.title}`)));
        actions.append(button("Usuń", () => this.run(() => window.mcs.modsRemove(s.id), `Usunięto ${s.title}`), "danger"));
        const status = !s.valid ? el("span", { class: "bad", title: s.problems.join("\n") }, "niepoprawny") : s.hasAudio ? el("span", { class: "ok" }, "gotowy") : el("span", { class: "warn" }, "brak audio");
        return el("tr", {}, el("td", {}, s.title), el("td", {}, s.id), el("td", {}, s.version), el("td", {}, status), actions);
      }),
    );
    $("#installed-empty").hidden = this.installed.length > 0;
  }
}
