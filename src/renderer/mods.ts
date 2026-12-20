import { searchIndex } from "../core/manager/search";
import type { IndexResult, InstalledSong } from "../core/manager/modManager";
import { planUpdate } from "../core/manager/plan";
import type { Result } from "../shared/api";
import { $, button, el, toast } from "./ui";

const mb = (n: number) => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;

export class ModsView {
  private index: IndexResult | null = null;
  private installed: InstalledSong[] = [];
  private busy = false;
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
    $("#btn-install-zip").onclick = () => this.run(() => window.mcs.modsInstallZip(), "Installed from ZIP");
    $("#mods-search").oninput = () => this.renderIndex();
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
    else $("#index-status").textContent = "Set the index.json address (GitHub repository) to browse songs.";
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
    $("#index-status").textContent = `${r.value.index.songs.length} songs · ${src} · ${new Date(r.value.fetchedAt).toLocaleString()}`;
    this.renderIndex();
  }

  private async loadInstalled(): Promise<void> {
    const r = await window.mcs.modsInstalled();
    if (!r.ok) return toast(r.error, "error");
    this.installed = r.value;
    this.renderInstalled();
    this.renderIndex();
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

  private async run<T>(fn: () => Promise<Result<T>>, okMsg: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    document.body.classList.add("busy");
    try {
      const r = await this.withProgress(fn);
      if (!r.ok) {
        if (r.code === "E_AUDIO_REQUIRED") {
          const id = r.details?.id;
          if (typeof id === "string") this.audioRequired.add(id);
          toast("The new version needs a different audio file. Use “Choose Audio for Update” — the installed version was not changed.", "warn");
        } else if (r.code === "E_CANCELLED") toast("Cancelled — nothing was changed", "warn");
        else if (r.error !== "Cancelled") toast(`${r.error}${r.issues?.length ? ` (${r.issues.map((i) => i.code).join(", ")})` : ""}`, "error");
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

  private renderIndex(): void {
    const body = $("#index-rows");
    if (!this.index) return body.replaceChildren();
    const songs = searchIndex(this.index.index, $<HTMLInputElement>("#mods-search").value);
    body.replaceChildren(
      ...songs.map((s) => {
        const inst = this.installed.find((i) => i.id === s.id);
        const actions = el("td", { class: "actions" });
        const plan = planUpdate(s, inst);
        if (!inst) {
          actions.append(button("Install", () => this.run(() => window.mcs.modsInstall(s.id, "full"), `Installed ${s.title}`)));
          if (s.packages.some((p) => p.variant === "noaudio"))
            actions.append(button("Without Audio", () => this.run(() => window.mcs.modsInstall(s.id, "noaudio"), `Installed ${s.title} (without audio)`), "secondary"));
        } else if (inst.ownership !== "managed") {
          actions.append(el("span", { class: "muted", title: inst.ownershipReason ?? "" }, "added manually — not changed"));
        } else if (plan && (plan.audioRequired || this.audioRequired.has(s.id))) {
          actions.append(button("Choose Audio for Update", () => this.run(() => window.mcs.modsUpdate(s.id, true), `Updated ${s.title} to ${plan.version}`)));
        } else if (plan) {
          actions.append(button(`Update to ${plan.version}`, () => this.run(() => window.mcs.modsUpdate(s.id, false), `Updated ${s.title}`)));
        } else actions.append(el("span", { class: "muted" }, "installed"));
        return el("tr", {}, el("td", {}, s.title), el("td", {}, s.artist), el("td", {}, s.mapper), el("td", {}, s.version), actions);
      }),
    );
  }

  private renderInstalled(): void {
    $("#installed-rows").replaceChildren(
      ...this.installed.map((s) => {
        const actions = el("td", { class: "actions" });
        // Opening only reads the folder, so manually added songs can be opened too.
        if (s.valid && this.onEdit) actions.append(button("Edit", () => this.onEdit!(s.id), "secondary"));
        let status: HTMLElement;
        if (s.ownership !== "managed") {
          // Added by hand (or with an untrustworthy receipt): shown, never modified.
          status = el("span", { class: "muted", title: s.ownershipReason ?? "" }, "Added manually");
        } else {
          if (s.valid && !s.hasAudio) actions.append(button("Add Audio", () => this.run(() => window.mcs.modsFillAudio(s.id), `Added audio to ${s.title}`)));
          actions.append(button("Remove", () => this.run(() => window.mcs.modsRemove(s.id), `Removed ${s.title}`), "danger"));
          status = !s.valid ? el("span", { class: "bad", title: s.problems.join("\n") }, "invalid") : s.hasAudio ? el("span", { class: "ok" }, "ready") : el("span", { class: "warn" }, "Needs audio");
        }
        return el("tr", {}, el("td", {}, s.title), el("td", {}, s.id), el("td", {}, s.version), el("td", {}, status), actions);
      }),
    );
    $("#installed-empty").hidden = this.installed.length > 0;
  }
}
