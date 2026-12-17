import { addNote, removeNoteNear } from "../core/editing";
import type { ValidationIssue } from "../core/errors";
import { newProject, snapLengthMs, snapMs, type ProjectFile } from "../core/project";
import { ALLOWED_SNAPS, type Note, type Timing } from "../core/types";
import type { AudioFilePayload } from "../shared/api";
import { AudioEngine } from "./audioEngine";
import { History } from "./history";
import { $, el, toast } from "./ui";
import { computePeaks, draw, laneAt, msToX, xToMs, type View } from "./waveform";

export class Editor {
  project: ProjectFile = newProject();
  projectPath: string | null = null;
  audioPath: string | null = null;
  diffIndex = 0;
  dirty = false;
  peaks: Float32Array | null = null;
  view: View = { startMs: -200, pxPerMs: 0.25 };
  readonly history = new History<ProjectFile>();
  readonly engine = new AudioEngine(() => this.project.timing, () => this.notes);
  private hover?: { ms: number; lane: number };
  private issues: ValidationIssue[] = [];
  private validateTimer: number | undefined;
  readonly canvas = $<HTMLCanvasElement>("#timeline");

  get notes(): Note[] {
    return this.project.difficulties[this.diffIndex]?.notes ?? [];
  }

  get durationMs(): number {
    return this.project.audio?.durationMs ?? 0;
  }

  init(): void {
    this.bindToolbar();
    this.bindCanvas();
    this.bindKeys();
    this.engine.onEnded = () => this.refreshButtons();
    this.syncForm();
    const loop = () => {
      if (this.engine.playing) this.follow();
      this.render();
      $("#position").textContent = fmt(this.engine.positionMs()) + " / " + fmt(this.durationMs);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    this.scheduleValidation();
  }

  // ------------------------------------------------------------ state changes

  /** Every edit goes through here so it is undoable. */
  private edit(mutator: (p: ProjectFile) => void): void {
    this.history.record(this.project);
    const next: ProjectFile = JSON.parse(JSON.stringify(this.project));
    mutator(next);
    this.project = next;
    this.dirty = true;
    this.syncForm();
    this.scheduleValidation();
  }

  undo(): void {
    const prev = this.history.undo(this.project);
    if (prev) {
      this.project = prev;
      this.diffIndex = Math.min(this.diffIndex, prev.difficulties.length - 1);
      this.dirty = true;
      this.syncForm();
      this.scheduleValidation();
    }
  }

  redo(): void {
    const next = this.history.redo(this.project);
    if (next) {
      this.project = next;
      this.dirty = true;
      this.syncForm();
      this.scheduleValidation();
    }
  }

  async loadAudio(a: AudioFilePayload, keepNotes = true): Promise<void> {
    const buf = await this.engine.load(a.bytes);
    this.peaks = computePeaks(buf);
    this.audioPath = a.path;
    const durationMs = Math.floor(buf.duration * 1000);
    const set = (p: ProjectFile) => {
      p.audio = { path: a.path, durationMs, sha256: p.audio?.sha256 ?? "" };
    };
    if (keepNotes) this.edit(set);
    else set(this.project);
    this.view = { startMs: -200, pxPerMs: Math.min(1, Math.max(0.05, (this.canvas.clientWidth - 60) / Math.max(1, durationMs + 400))) };
    $("#audio-name").textContent = `${a.name} · ${buf.numberOfChannels} kan. · ${buf.sampleRate} Hz · ${fmt(durationMs)}`;
    this.refreshButtons();
  }

  // ------------------------------------------------------------ toolbar

  private bindToolbar(): void {
    $("#btn-new").onclick = () => {
      if (this.dirty && !confirm("Porzucić niezapisane zmiany?")) return;
      this.engine.stop();
      this.project = newProject();
      this.projectPath = null;
      this.audioPath = null;
      this.peaks = null;
      this.engine.buffer = null;
      this.history.clear();
      this.dirty = false;
      $("#audio-name").textContent = "brak audio";
      this.syncForm();
      this.scheduleValidation();
    };
    $("#btn-audio").onclick = async () => {
      const r = await window.mcs.openAudio();
      if (!r.ok) return toast(r.error, "error");
      if (r.value) {
        try {
          await this.loadAudio(r.value);
          toast(`Zaimportowano ${r.value.name}`);
        } catch (e) {
          toast(`Nie można zdekodować audio: ${(e as Error).message}`, "error");
        }
      }
    };
    $("#btn-open").onclick = async () => {
      const r = await window.mcs.openProject();
      if (!r.ok) return toast(r.error, "error");
      if (!r.value) return;
      this.engine.stop();
      this.project = r.value.project;
      this.projectPath = r.value.path;
      this.diffIndex = 0;
      this.history.clear();
      this.peaks = null;
      this.audioPath = null;
      if (r.value.audio) await this.loadAudio(r.value.audio, false);
      else toast("Nie znaleziono pliku audio projektu — zaimportuj go ponownie", "warn");
      this.dirty = false;
      this.syncForm();
      this.scheduleValidation();
      toast(`Otwarto ${r.value.path}`);
    };
    const save = async (saveAs: boolean) => {
      const r = await window.mcs.saveProject(this.project, this.projectPath, this.audioPath, saveAs);
      if (!r.ok) return toast(r.error, "error");
      if (!r.value) return;
      this.projectPath = r.value.path;
      if (this.project.audio && r.value.project.audio) this.project.audio.sha256 = r.value.project.audio.sha256;
      this.dirty = false;
      toast(`Zapisano ${r.value.path}`);
    };
    $("#btn-save").onclick = () => save(false);
    $("#btn-saveas").onclick = () => save(true);
    $("#btn-play").onclick = () => this.togglePlay();
    $("#btn-stop").onclick = () => {
      this.engine.stop();
      this.view.startMs = -200;
      this.refreshButtons();
    };
    $("#btn-undo").onclick = () => this.undo();
    $("#btn-redo").onclick = () => this.redo();
    $<HTMLInputElement>("#chk-metronome").onchange = (e) => (this.engine.metronome = (e.target as HTMLInputElement).checked);
    $<HTMLInputElement>("#chk-hitsound").onchange = (e) => (this.engine.hitsounds = (e.target as HTMLInputElement).checked);
    $("#btn-export").onclick = () => this.export(true);
    $("#btn-export-noaudio").onclick = () => this.export(false);

    const snapSel = $<HTMLSelectElement>("#snap");
    for (const s of ALLOWED_SNAPS) snapSel.append(el("option", { value: String(s) }, `1/${s}`));

    const num = (id: string, apply: (p: ProjectFile, v: number) => void) => {
      $<HTMLInputElement>(id).onchange = (e) => {
        const v = Number((e.target as HTMLInputElement).value);
        if (Number.isFinite(v)) this.edit((p) => apply(p, v));
      };
    };
    num("#bpm", (p, v) => (p.timing.bpm = v));
    num("#offset", (p, v) => (p.timing.offsetMs = v));
    snapSel.onchange = () => this.edit((p) => (p.timing.snap = Number(snapSel.value) as Timing["snap"]));
    for (const key of ["id", "title", "artist", "mapper", "version"] as const) {
      $<HTMLInputElement>(`#meta-${key}`).onchange = (e) => this.edit((p) => (p.meta[key] = (e.target as HTMLInputElement).value.trim()));
    }
    $<HTMLSelectElement>("#difficulty").onchange = (e) => {
      this.diffIndex = Number((e.target as HTMLSelectElement).value);
      this.syncForm();
    };
    $("#btn-add-diff").onclick = () => {
      const input = $<HTMLInputElement>("#new-diff-id");
      const id = input.value.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) return toast("Identyfikator: małe litery, cyfry i myślniki", "error");
      input.value = "";
      if (this.project.difficulties.some((d) => d.id === id)) return toast("Taki poziom już istnieje", "error");
      this.edit((p) => p.difficulties.push({ id, name: id[0]!.toUpperCase() + id.slice(1), level: 5, notes: [] }));
      this.diffIndex = this.project.difficulties.length - 1;
      this.syncForm();
    };
    $<HTMLInputElement>("#diff-level").onchange = (e) =>
      this.edit((p) => (p.difficulties[this.diffIndex]!.level = Number((e.target as HTMLInputElement).value)));
  }

  private async export(includeAudio: boolean): Promise<void> {
    if (!this.audioPath) return toast("Najpierw zaimportuj audio", "error");
    const r = await window.mcs.exportZip(this.project, this.audioPath, includeAudio);
    if (!r.ok) {
      this.issues = r.issues ?? [];
      this.renderIssues();
      return toast(`Eksport zablokowany: ${r.issues?.length ? `${r.issues.length} błąd(y) walidacji` : r.error}`, "error");
    }
    if (r.value) toast(`Wyeksportowano ${r.value.fileName}`);
  }

  togglePlay(): void {
    if (!this.engine.buffer) return toast("Najpierw zaimportuj audio", "warn");
    if (this.engine.playing) this.engine.pause();
    else void this.engine.play();
    this.refreshButtons();
  }

  private refreshButtons(): void {
    $("#btn-play").textContent = this.engine.playing ? "⏸ Pauza" : "▶ Odtwórz";
  }

  // ------------------------------------------------------------ form sync

  syncForm(): void {
    const p = this.project;
    const set = (id: string, v: string | number) => {
      const i = $<HTMLInputElement>(id);
      if (document.activeElement !== i) i.value = String(v);
    };
    set("#bpm", p.timing.bpm);
    set("#offset", p.timing.offsetMs);
    $<HTMLSelectElement>("#snap").value = String(p.timing.snap);
    for (const k of ["id", "title", "artist", "mapper", "version"] as const) set(`#meta-${k}`, p.meta[k]);
    const sel = $<HTMLSelectElement>("#difficulty");
    sel.replaceChildren(...p.difficulties.map((d, i) => el("option", { value: String(i) }, `${d.name} (${d.notes.length})`)));
    sel.value = String(this.diffIndex);
    set("#diff-level", p.difficulties[this.diffIndex]?.level ?? 1);
    $<HTMLButtonElement>("#btn-undo").disabled = !this.history.canUndo;
    $<HTMLButtonElement>("#btn-redo").disabled = !this.history.canRedo;
    document.title = `${this.dirty ? "• " : ""}${p.meta.title} — Maestro Custom Songs`;
  }

  private scheduleValidation(): void {
    window.clearTimeout(this.validateTimer);
    this.validateTimer = window.setTimeout(async () => {
      this.issues = await window.mcs.validateProject(this.project);
      this.renderIssues();
    }, 150);
  }

  private renderIssues(): void {
    const box = $("#issues");
    const ok = this.issues.length === 0;
    $("#export-state").textContent = ok ? "✓ gotowe do eksportu" : `✗ ${this.issues.length} problem(ów) blokuje eksport`;
    $("#export-state").className = ok ? "ok" : "bad";
    box.replaceChildren(...this.issues.slice(0, 50).map((i) => el("li", {}, `${i.code} · ${i.path} · ${i.message}`)));
    for (const id of ["#btn-export", "#btn-export-noaudio"]) $<HTMLButtonElement>(id).disabled = !ok;
  }

  // ------------------------------------------------------------ canvas

  private follow(): void {
    const w = this.canvas.clientWidth;
    const x = msToX(this.view, this.engine.positionMs());
    if (x > w * 0.75 || x < 0) this.view.startMs = this.engine.positionMs() - (w * 0.25) / this.view.pxPerMs;
  }

  render(): void {
    draw(this.canvas, {
      view: this.view,
      peaks: this.peaks,
      durationMs: this.durationMs,
      timing: this.project.timing,
      notes: this.notes,
      positionMs: this.engine.positionMs(),
      hover: this.hover,
    });
  }

  private bindCanvas(): void {
    const c = this.canvas;
    c.addEventListener("contextmenu", (e) => e.preventDefault());
    c.addEventListener("mousemove", (e) => {
      const lane = laneAt(e.offsetY);
      this.hover = lane === undefined || !this.project.audio ? undefined : { lane, ms: snapMs(this.project.timing, xToMs(this.view, e.offsetX)) };
    });
    c.addEventListener("mouseleave", () => (this.hover = undefined));
    c.addEventListener("mousedown", (e) => {
      const lane = laneAt(e.offsetY);
      const ms = xToMs(this.view, e.offsetX);
      if (lane === undefined) {
        this.engine.seek(Math.max(0, ms));
        return;
      }
      if (!this.project.audio) return toast("Najpierw zaimportuj audio", "warn");
      const tol = 8 / this.view.pxPerMs;
      if (e.button === 2) {
        const before = this.notes;
        const after = removeNoteNear(before, ms, lane, tol);
        if (after !== before) this.edit((p) => (p.difficulties[this.diffIndex]!.notes = after));
        return;
      }
      if (e.button !== 0) return;
      const t = snapMs(this.project.timing, ms);
      const note: Note = e.altKey ? { t, lane, type: "hold", durationMs: snapLengthMs(this.project.timing) * 2 } : { t, lane, type: "tap" };
      this.edit((p) => (p.difficulties[this.diffIndex]!.notes = addNote(p.difficulties[this.diffIndex]!.notes, note)));
    });
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        if (e.ctrlKey) {
          const anchor = xToMs(this.view, e.offsetX);
          this.view.pxPerMs = Math.min(4, Math.max(0.005, this.view.pxPerMs * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
          this.view.startMs = anchor - e.offsetX / this.view.pxPerMs;
        } else {
          this.view.startMs += (e.deltaY + e.deltaX) / this.view.pxPerMs / 2;
        }
      },
      { passive: false },
    );
  }

  private bindKeys(): void {
    window.addEventListener("keydown", (e) => {
      if ((e.target as HTMLElement).tagName === "INPUT" || !$("#tab-editor").classList.contains("active")) return;
      if (e.code === "Space") {
        e.preventDefault();
        this.togglePlay();
      } else if (e.ctrlKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
      } else if (e.ctrlKey && e.key.toLowerCase() === "y") {
        e.preventDefault();
        this.redo();
      } else if (e.ctrlKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        $("#btn-save").click();
      } else if (e.key === "m") {
        const c = $<HTMLInputElement>("#chk-metronome");
        c.checked = !c.checked;
        this.engine.metronome = c.checked;
      }
    });
  }
}

export function fmt(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`;
}
