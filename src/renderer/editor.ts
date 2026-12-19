import { analyzeOnsets, autoMap, estimateTempo, mixToMono, type Density } from "../core/automap";
import { addNote, removeNoteNear } from "../core/editing";
import type { ValidationIssue } from "../core/errors";
import { newProject, snapLengthMs, snapMs, type ProjectFile } from "../core/project";
import { ALLOWED_SNAPS, type Note, type Timing } from "../core/types";
import type { AudioFilePayload, OpenedProject, Result } from "../shared/api";
import { AudioEngine } from "./audioEngine";
import { History } from "./history";
import { $, el, toast } from "./ui";
import { computePeaks, draw, inGutter, laneAt, LANES, LAYOUT, msToX, xToMs, type View } from "./waveform";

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
  private hover?: { ms: number; lane: number; remove: boolean };
  /** guided steps: the tempo counts as set once the user touched it (or opened a project) */
  private tempoSet = false;
  private exported = false;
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
    this.view = { startMs: -200, pxPerMs: Math.min(1, Math.max(0.05, (this.canvas.clientWidth - LAYOUT.gutter - 24) / Math.max(1, durationMs + 400))) };
    $("#audio-name").textContent = `${a.name} · ${fmt(durationMs)}`;
    this.refreshButtons();
    this.syncForm();
  }

  // ------------------------------------------------------------ toolbar

  private bindToolbar(): void {
    $("#btn-new").onclick = () => {
      if (this.dirty && !confirm("Discard unsaved changes?")) return;
      this.engine.stop();
      this.project = newProject();
      this.projectPath = null;
      this.audioPath = null;
      this.peaks = null;
      this.engine.buffer = null;
      this.history.clear();
      this.dirty = false;
      this.tempoSet = false;
      this.exported = false;
      $("#audio-name").textContent = "no song loaded";
      this.syncForm();
      this.scheduleValidation();
    };
    $("#btn-audio").onclick = async () => {
      const r = await window.mcs.openAudio();
      if (!r.ok) return toast(r.error, "error");
      if (r.value) {
        try {
          await this.loadAudio(r.value);
          toast(`Imported ${r.value.name}`);
        } catch (e) {
          toast(`Cannot decode audio: ${(e as Error).message}`, "error");
        }
      }
    };
    $("#btn-open").onclick = async () => {
      if (this.dirty && !confirm("Discard unsaved changes?")) return;
      const r = await window.mcs.openProject();
      if (!r.ok) return toast(openError(r), "error");
      if (r.value) await this.applyOpened(r.value);
    };
    const save = async (saveAs: boolean) => {
      const r = await window.mcs.saveProject(this.project, this.projectPath, this.audioPath, saveAs);
      if (!r.ok) return toast(r.error, "error");
      if (!r.value) return;
      this.projectPath = r.value.path;
      if (this.project.audio && r.value.project.audio) this.project.audio.sha256 = r.value.project.audio.sha256;
      this.dirty = false;
      toast(`Saved ${r.value.path}`);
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
    $("#btn-automap").onclick = () => void this.runAutoMap();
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
    num("#bpm", (p, v) => {
      p.timing.bpm = v;
      this.tempoSet = true;
    });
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
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) return toast("Id: lowercase letters, digits and hyphens", "error");
      input.value = "";
      if (this.project.difficulties.some((d) => d.id === id)) return toast("That difficulty already exists", "error");
      this.edit((p) => p.difficulties.push({ id, name: id[0]!.toUpperCase() + id.slice(1), level: 5, notes: [] }));
      this.diffIndex = this.project.difficulties.length - 1;
      this.syncForm();
    };
    $<HTMLInputElement>("#diff-level").onchange = (e) =>
      this.edit((p) => (p.difficulties[this.diffIndex]!.level = Number((e.target as HTMLInputElement).value)));
  }

  /** Opens an installed song from the Mod Manager as a new, unsaved project. */
  async openSong(id: string): Promise<void> {
    if (this.dirty && !confirm("Discard unsaved changes?")) return;
    const r = await window.mcs.openSongInEditor(id);
    if (!r.ok) return toast(openError(r), "error");
    await this.applyOpened(r.value);
  }

  private async applyOpened(o: OpenedProject): Promise<void> {
    this.engine.stop();
    this.project = o.project;
    this.projectPath = o.path;
    this.diffIndex = 0;
    this.tempoSet = true;
    this.exported = false;
    this.history.clear();
    this.peaks = null;
    this.audioPath = null;
    this.engine.buffer = null;
    $("#audio-name").textContent = "no song loaded";
    if (o.audio) {
      try {
        await this.loadAudio(o.audio, false);
      } catch (e) {
        toast(`Cannot decode audio: ${(e as Error).message}`, "error");
      }
    } else toast(o.path ? "The project's audio file was not found — import it again" : "This package has no audio — use Import Audio to add the song's audio file", "warn");
    this.dirty = false;
    this.syncForm();
    this.scheduleValidation();
    for (const w of o.warnings) toast(w, "warn");
    toast(o.path ? `Opened ${o.source}` : `Opened ${o.source} as a new project — Save to keep your changes`);
  }

  /**
   * Places notes where new sounds start (core/automap): optionally detects the tempo first, then fills the
   * current difficulty. One edit, so Ctrl+Z restores the previous notes and tempo.
   */
  async runAutoMap(): Promise<void> {
    const buf = this.engine.buffer;
    if (!buf || !this.project.audio) return toast("Import a song first", "warn");
    const density = $<HTMLSelectElement>("#automap-density").value as Density;
    const detect = $<HTMLInputElement>("#automap-tempo").checked;
    const d = this.project.difficulties[this.diffIndex]!;
    if (d.notes.length && !confirm(`Replace the ${d.notes.length} notes in ${d.name} with generated ones? (Ctrl+Z undoes it)`)) return;
    const btn = $<HTMLButtonElement>("#btn-automap");
    btn.disabled = true;
    btn.textContent = "Analysing…";
    await new Promise((r) => setTimeout(r, 30)); // let the button repaint before the analysis blocks the thread
    try {
      const channels = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
      const analysis = analyzeOnsets(mixToMono(channels), buf.sampleRate);
      const timing = { ...this.project.timing };
      if (detect) Object.assign(timing, estimateTempo(analysis));
      const notes = autoMap(analysis, timing, { density, durationMs: this.durationMs });
      this.edit((p) => {
        p.timing = timing;
        p.difficulties[this.diffIndex]!.notes = notes;
      });
      if (detect) this.tempoSet = true;
      ($("#automap") as HTMLDetailsElement).open = false;
      toast(notes.length ? `Placed ${notes.length} notes${detect ? ` at ${timing.bpm} BPM (offset ${timing.offsetMs} ms)` : ""} — listen through and adjust` : "No clear note onsets were found in this audio", notes.length ? "info" : "warn");
    } catch (e) {
      toast(`Auto-map failed: ${(e as Error).message}`, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Generate notes";
    }
  }

  private async export(includeAudio: boolean): Promise<void> {
    if (!this.audioPath) return toast("Import a song first", "error");
    const r = await window.mcs.exportZip(this.project, this.audioPath, includeAudio);
    if (!r.ok) {
      this.issues = r.issues ?? [];
      this.renderIssues();
      return toast(`Export blocked: ${r.issues?.length ? `${r.issues.length} validation error(s)` : r.error}`, "error");
    }
    if (r.value) {
      this.exported = true;
      this.syncForm();
      toast(`Exported ${r.value.fileName}`);
    }
  }

  togglePlay(): void {
    if (!this.engine.buffer) return toast("Import a song first", "warn");
    if (this.engine.playing) this.engine.pause();
    else void this.engine.play();
    this.refreshButtons();
  }

  private refreshButtons(): void {
    $("#btn-play").textContent = this.engine.playing ? "⏸ Pause" : "▶ Play";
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
    const d = p.difficulties[this.diffIndex];
    $("#note-count").textContent = `${this.notes.length} note${this.notes.length === 1 ? "" : "s"} in ${d?.name ?? "—"}`;
    this.renderSteps();
  }

  /** 1 audio → 2 tempo → 3 notes → 4 export, ticked as they are done; the first open one is highlighted. */
  private renderSteps(): void {
    const done = [!!this.peaks, !!this.peaks && this.tempoSet, this.notes.length > 0, this.exported];
    const current = done.indexOf(false);
    document.querySelectorAll<HTMLElement>("#steps li").forEach((li, i) => {
      li.classList.toggle("done", done[i]!);
      li.classList.toggle("current", i === current);
    });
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
    $("#export-state").textContent = ok ? "✓ ready to export" : `✗ ${this.issues.length} problem(s) block the export`;
    $("#export-state").className = ok ? "ok" : "bad";
    box.replaceChildren(...this.issues.slice(0, 50).map((i) => el("li", {}, `${i.code} · ${i.path} · ${i.message}`)));
    for (const id of ["#btn-export", "#btn-export-noaudio"]) $<HTMLButtonElement>(id).disabled = !ok;
  }

  // ------------------------------------------------------------ canvas

  private follow(): void {
    const w = this.canvas.clientWidth;
    const x = msToX(this.view, this.engine.positionMs());
    if (x > w * 0.75 || x < LAYOUT.gutter) this.view.startMs = this.engine.positionMs() - ((w - LAYOUT.gutter) * 0.25) / this.view.pxPerMs;
  }

  /** The note a click at (ms, lane) would hit, if any. */
  private noteAt(ms: number, lane: number): Note | undefined {
    // a click that would snap onto an existing note means that note, even if the cursor is a little off it
    const snapped = snapMs(this.project.timing, ms);
    const exact = this.notes.find((n) => n.lane === lane && n.t === snapped);
    if (exact) return exact;
    const tol = 18 / this.view.pxPerMs;
    let best: Note | undefined;
    let bestDist = Infinity;
    for (const n of this.notes) {
      if (n.lane !== lane) continue;
      const end = n.t + (n.durationMs ?? 0);
      const dist = ms < n.t ? n.t - ms : ms > end ? ms - end : 0;
      if (dist <= tol && dist < bestDist) {
        best = n;
        bestDist = dist;
      }
    }
    return best;
  }

  private removeNote(ms: number, lane: number): void {
    const hit = this.noteAt(ms, lane);
    if (!hit) return;
    const after = removeNoteNear(this.notes, hit.t, lane, 0.5);
    if (after !== this.notes) this.edit((p) => (p.difficulties[this.diffIndex]!.notes = after));
  }

  private placeNote(ms: number, lane: number, hold: boolean): void {
    const t = snapMs(this.project.timing, ms);
    const note: Note = hold ? { t, lane, type: "hold", durationMs: snapLengthMs(this.project.timing) * 2 } : { t, lane, type: "tap" };
    this.edit((p) => (p.difficulties[this.diffIndex]!.notes = addNote(p.difficulties[this.diffIndex]!.notes, note)));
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
      if (lane === undefined || !this.peaks || inGutter(e.offsetX)) {
        this.hover = undefined;
        c.style.cursor = this.peaks ? (inGutter(e.offsetX) ? "default" : "pointer") : "pointer";
        return;
      }
      const ms = xToMs(this.view, e.offsetX);
      const hit = this.noteAt(ms, lane);
      this.hover = hit ? { lane, ms: hit.t, remove: true } : { lane, ms: snapMs(this.project.timing, ms), remove: false };
      c.style.cursor = "pointer";
      c.title = hit ? "Click to remove this note" : `Click to add a ${LANES[lane]!.name} note`;
    });
    c.addEventListener("mouseleave", () => (this.hover = undefined));
    c.addEventListener("mousedown", (e) => {
      // no song yet: the timeline itself is the import button
      if (!this.peaks) return void $("#btn-audio").click();
      if (inGutter(e.offsetX)) return;
      const lane = laneAt(e.offsetY);
      const ms = xToMs(this.view, e.offsetX);
      if (lane === undefined) {
        this.engine.seek(Math.max(0, ms));
        return;
      }
      if (e.button === 2) return this.removeNote(ms, lane);
      if (e.button !== 0) return;
      // click toggles: on a note it removes it, on an empty spot it adds one (Alt = hold)
      if (this.noteAt(ms, lane)) this.removeNote(ms, lane);
      else this.placeNote(ms, lane, e.altKey);
      this.hover = undefined;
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
      } else if (!e.ctrlKey && !e.altKey && Object.values(LANES).some((l) => l.key === e.key)) {
        // tap along: arrow keys add a note at the playhead (works while playing)
        e.preventDefault();
        if (!this.peaks) return toast("Import a song first", "warn");
        const lane = Number(Object.entries(LANES).find(([, l]) => l.key === e.key)![0]);
        this.placeNote(this.engine.positionMs(), lane, false);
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

/** "the song package is not valid" plus the first problems, so the user sees why it did not open. */
function openError(r: Extract<Result<unknown>, { ok: false }>): string {
  const issues = r.issues?.slice(0, 3).map((i) => `${i.path}: ${i.message}`) ?? [];
  return issues.length ? `${r.error} — ${issues.join("; ")}` : r.error;
}
