import { matchesSong } from "../core/manager/search";
import type { IndexResult, InstalledSong } from "../core/manager/modManager";
import { planUpdate } from "../core/manager/plan";
import type { IndexSong } from "../core/types";
import type { Result } from "../shared/api";
import { measureAudio } from "./audio-length";
import { $, button, el, toast } from "./ui";

const mb = (n: number) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;

type Filter = "all" | "installed" | "updates" | "available";

/** One song, whether it is installed, in the index, or both. */
interface Row {
  id: string;
  title: string;
  artist: string;
  mapper: string;
  installed?: InstalledSong;
  entry?: IndexSong;
}

export class ModsView {
  private index: IndexResult | null = null;
  private installed: InstalledSong[] = [];
  private busy = false;
  private filter: Filter = "all";
  /** Songs whose update was refused with E_AUDIO_REQUIRED (in case the index changed since the plan). */
  private readonly audioRequired = new Set<string>();
  /** Set by index.ts: opens an installed song in the beatmap editor. */
  onEdit?: (id: string) => void;

  init(): void {
    $("#btn-refresh-index").onclick = () => this.loadIndex(true);
    $("#btn-mods-cancel").onclick = () => void window.mcs.modsCancel();
    window.mcs.onModsProgress(({ received, total }) => {
      const bar = $<HTMLProgressElement>("#mods-progress-bar");
      bar.max = Math.max(1, total);
      bar.value = received;
      $("#mods-progress-text").textContent = `${mb(received)} of ${mb(total)}`;
    });
    window.mcs.onMeasureAudio(measureAudio);
    $("#btn-install-zip").onclick = () => this.run(() => window.mcs.modsInstallZip(), "Installed from ZIP");
    $("#mods-search").oninput = () => this.render();
    for (const b of document.querySelectorAll<HTMLButtonElement>("#mods-filter button")) {
      b.onclick = () => {
        this.filter = b.dataset.filter as Filter;
        document.querySelectorAll("#mods-filter button").forEach((x) => x.classList.toggle("active", x === b));
        this.render();
      };
    }
    $("#mods-error-close").onclick = () => this.showError("");
    $("#btn-songs-root").onclick = async () => {
      const r = await window.mcs.chooseSongsRoot();
      if (r.ok && r.value) {
        $("#songs-root").textContent = r.value.songsRoot;
        await this.loadInstalled();
      }
    };
    $("#btn-build-index").onclick = () => void this.buildIndex();
    $("#btn-save-index-url").onclick = async () => {
      try {
        await window.mcs.setSettings({ indexUrl: $<HTMLInputElement>("#index-url").value.trim() });
      } catch (e) {
        // e.g. an http:// address: only https:// is accepted
        return toast(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""), "error");
      }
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
    else $("#index-status").textContent = "No song index is set: you see your installed songs only. Add an index address under “Folder and song index” to browse more.";
  }

  private async loadIndex(force: boolean): Promise<void> {
    $("#index-status").textContent = "Fetching the index…";
    const r = await this.withProgress(() => window.mcs.modsIndex(force));
    if (!r.ok) {
      $("#index-status").textContent = r.code === "E_CANCELLED" ? "Cancelled — press Refresh Index to try again." : `Index error: ${r.error}`;
      return;
    }
    this.index = r.value;
    const src = { network: "from the network", cache: "from cache", "cache-revalidated": "from cache (ETag checked)", "cache-offline": "from cache — offline" }[r.value.source];
    $("#index-status").textContent = `Index: ${r.value.index.songs.length} songs · ${src} · ${new Date(r.value.fetchedAt).toLocaleString()}`;
    this.render();
  }

  private async loadInstalled(): Promise<void> {
    const r = await window.mcs.modsInstalled();
    if (!r.ok) return toast(r.error, "error");
    this.installed = r.value;
    this.render();
  }

  /** A song ZIP dropped on the Mods tab: installed like "Install from ZIP…". */
  async installDropped(file: File): Promise<void> {
    await this.run(() => window.mcs.openDropped(file, "mods"), `Installed ${file.name}`);
  }

  private async buildIndex(): Promise<void> {
    const base = $<HTMLInputElement>("#share-base").value.trim();
    if (!base) return toast("Enter the address where the ZIPs will be downloaded from", "warn");
    const r = await window.mcs.buildSongIndex(base);
    if (!r.ok) return toast(r.error, "error");
    if (!r.value) return;
    const v = r.value;
    $("#share-result").textContent = `Saved ${v.path} — ${v.songs} song${v.songs === 1 ? "" : "s"}, ${v.packages} package${v.packages === 1 ? "" : "s"}`;
    $("#share-skipped").replaceChildren(...v.skipped.map((x) => el("li", {}, `Left out ${x.fileName}: ${x.reason}`)));
    toast(`index.json created with ${v.songs} song${v.songs === 1 ? "" : "s"} — upload it next to the ZIPs`);
  }

  /** Shows the progress bar with a Cancel button while a network operation runs. */
  private async withProgress<T>(fn: () => Promise<T>): Promise<T> {
    const box = $("#mods-progress");
    $<HTMLProgressElement>("#mods-progress-bar").removeAttribute("value"); // indeterminate until bytes arrive
    $("#mods-progress-text").textContent = "Connecting…";
    const shown = setTimeout(() => (box.hidden = false), 250); // no flicker for cached or local operations
    try {
      return await fn();
    } finally {
      clearTimeout(shown);
      box.hidden = true;
    }
  }

  private async run<T>(fn: () => Promise<Result<T>>, okMsg: string, failMsg = "The package was not installed"): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.showError("");
    document.body.classList.add("busy");
    this.render(); // the buttons wait as well
    try {
      const r = await this.withProgress(fn);
      if (!r.ok) {
        if (r.code === "E_AUDIO_REQUIRED") {
          const id = r.details?.id;
          if (typeof id === "string") this.audioRequired.add(id);
          toast("The new version needs a different audio file. Use “Choose Audio for Update” — the installed version was not changed.", "warn");
        } else if (r.code === "E_CANCELLED") toast("Cancelled — nothing was changed", "warn");
        else if (r.error !== "Cancelled") this.showError(failMsg, r.issues?.length ? r.issues.map((i) => `${i.path}: ${i.message}`) : [r.error]);
      } else if (r.value !== null) {
        toast(okMsg);
        void window.mcs.gameSongsChanged(); // the game pak must be rebuilt
      }
    } finally {
      this.busy = false;
      document.body.classList.remove("busy");
      await this.loadInstalled();
    }
  }

  /** Stays until the next operation or until it is dismissed: an import error needs time to read. */
  private showError(title: string, details: string[] = []): void {
    $("#mods-error").hidden = !title;
    $("#mods-error-title").textContent = title;
    $("#mods-error-list").replaceChildren(...details.slice(0, 8).map((d) => el("li", {}, d)), ...(details.length > 8 ? [el("li", {}, `and ${details.length - 8} more`)] : []));
  }

  private rows(): Row[] {
    const out = new Map<string, Row>();
    for (const s of this.installed) out.set(s.id, { id: s.id, title: s.title, artist: s.artist, mapper: s.mapper, installed: s });
    for (const e of this.index?.index.songs ?? []) out.set(e.id, { title: e.title, artist: e.artist, mapper: e.mapper, ...out.get(e.id), id: e.id, entry: e });
    return [...out.values()].sort((a, b) => a.title.localeCompare(b.title));
  }

  private render(): void {
    const q = $<HTMLInputElement>("#mods-search").value, all = this.rows();
    const update = (r: Row) => !!r.installed && !!planUpdate(r.entry, r.installed);
    const inFilter = (r: Row) => (this.filter === "installed" ? !!r.installed : this.filter === "updates" ? update(r) : this.filter === "available" ? !r.installed : true);
    const shown = all.filter((r) => inFilter(r) && matchesSong({ ...r, tags: r.entry?.tags }, q));
    $("#song-rows").replaceChildren(...shown.map((r) => this.row(r)));
    const empty = !shown.length;
    $("#songs-empty").hidden = !empty;
    if (!empty) return;
    const [title, text] = q ? ["No song matches the search", "Try fewer words, or show all songs."]
      : this.filter === "updates" ? ["Everything is up to date", ""]
      : this.filter === "available" ? ["Nothing more to install", this.index ? "You have every song of the index." : "Set an index address below to browse songs."]
      : ["No songs yet", "Install a song package with “Install from ZIP…”, or export one from the editor."];
    $("#songs-empty-title").textContent = title!;
    $("#songs-empty-text").textContent = text!;
  }

  private row(r: Row): HTMLElement {
    const s = r.installed, e = r.entry, plan = s && planUpdate(e, s), actions = el("td", { class: "actions" });
    const act = (label: string, fn: () => void, cls = "") => {
      const b = button(label, fn, cls);
      b.disabled = this.busy;
      actions.append(b);
    };
    const why = s?.ownershipReason ?? "This folder was not installed by the app";
    let status: [string, string, string];
    if (!s) status = ["not installed", "muted", ""];
    else if (!s.valid) status = ["damaged", "bad", s.problems.join("\n")];
    else if (!s.hasAudio) status = ["needs audio", "warn", "This package came without audio: point the app at your own file of the song"];
    else if (plan) status = [`update to ${plan.version}`, "warn", ""];
    else if (s.ownership !== "managed") status = ["added by hand", "muted", `${why}: it can be opened and played, but the app does not change it`];
    else if (s.receipt?.packageAudio) status = ["ready · your audio", "ok", "You added a different file than the one the map was made with. If the notes are off the beat, pick another one with “Change Audio”."];
    else status = ["ready", "ok", ""];
    if (!s && e) {
      act("Install", () => this.run(() => window.mcs.modsInstall(e.id, "full"), `Installed ${e.title}`), "primary");
      if (e.packages.some((p) => p.variant === "noaudio")) act("Without Audio", () => this.run(() => window.mcs.modsInstall(e.id, "noaudio"), `Installed ${e.title} (without audio)`));
    }
    if (s) {
      if (plan && (plan.audioRequired || this.audioRequired.has(s.id))) act("Choose Audio for Update", () => this.run(() => window.mcs.modsUpdate(s.id, true), `Updated ${s.title} to ${plan.version}`, "The song was not updated"), "primary");
      else if (plan) act(`Update to ${plan.version}`, () => this.run(() => window.mcs.modsUpdate(s.id, false), `Updated ${s.title}`, "The song was not updated"), "primary");
      if (s.ownership === "managed" && s.valid && !s.hasAudio) act("Add Audio", () => this.run(() => window.mcs.modsFillAudio(s.id), `Added audio to ${s.title}`, "The audio was not added"), "primary");
      if (s.ownership === "managed" && s.valid && s.hasAudio && s.receipt?.packageAudio) act("Change Audio", () => this.run(() => window.mcs.modsFillAudio(s.id), `Changed the audio of ${s.title}`, "The audio was not changed"));
      // Opening only reads the folder, so manually added songs can be opened too.
      if (s.valid && this.onEdit) act("Open in editor", () => this.onEdit!(s.id));
      if (s.ownership === "managed") act("Remove", () => this.run(() => window.mcs.modsRemove(s.id), `Removed ${s.title}`, "The song was not removed"), "danger");
    }
    const levels = el("div", { class: "levels" }, ...(s?.difficulties ?? []).map((d) => el("span", { title: `Level ${d.level}` }, `${d.name} ${d.level}`)));
    return el("tr", { "data-song": r.id },
      el("td", { class: "song" }, el("b", {}, r.title), el("span", { class: "muted small" }, [r.artist, r.mapper && `map: ${r.mapper}`].filter(Boolean).join(" · "))),
      el("td", {}, s?.difficulties.length ? levels : el("span", { class: "muted", title: "The index does not list them; you see them after installing" }, "—")),
      el("td", { class: "num" }, s?.version ?? "—"),
      el("td", { class: "num" }, e?.version ?? "—"),
      el("td", {}, el("span", { class: `badge ${status[1]}`, title: status[2] }, status[0])),
      actions);
  }
}
