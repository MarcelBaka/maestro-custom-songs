import { analyzeOnsets, autoElements, autoMap, estimateTempo, mixToMono, type Density } from "../core/automap";
import { addNote, copyNotes, deleteNotes, dropLowNotes, mirrorNotes, noteKey, notesInBox, pasteNotes, removeNoteNear, shiftNotes, styleNotes, type NoteStyle } from "../core/editing";
import { sortCues, sortDynamics, sortSides } from "../core/beatmap-io";
import { blocksGame, maestroIssues, type PlayIssue, type PlayIssueKind } from "../core/maestro-check";
import { elementIssues, lineSideFor, sideAt, type ElementIssue } from "../core/orchestra";
import { issueTarget } from "../core/issue-target";
import { barBeat, refKey, type EventRef } from "../core/preview-model";
import { DEFAULT_SOUND, formatSound, sanitizeSound, type SoundSettings } from "../core/sound-settings";
import { TAP_RESET_MS, tapTempo } from "../core/tap-tempo";
import type { ValidationIssue } from "../core/errors";
import { newProject, snapLengthMs, snapMs, type ProjectFile } from "../core/project";
import { loopProblem, loopRange, NO_LOOP, type LoopMarks } from "../core/transport";
import { ALLOWED_SNAPS, CUE_INSTRUMENTS, CUE_NAMES, DYNAMICS_KINDS, SIDE_NAMES, SIDES, type Cue, type CueInstrument, type Dynamics, type DynamicsKind, type Note, type Side, type SideChange, type Timing } from "../core/types";
import type { AudioFilePayload, DroppedResult, OpenedProject, Result } from "../shared/api";
import { AudioEngine } from "./audioEngine";
import { History } from "./history";
import { $, button, el, toast } from "./ui";
import { DEFAULT_ENSEMBLE, type EnsembleId } from "../core/ensemble";
import { performerPicker } from "./performers";
import { drawOverview } from "./overview";
import { PreviewPanel } from "./previewPanel";
import { computePeaks, draw, DYNAMICS_LOOK, fitLayout, inGutter, laneAt, laneRowY, LANES, LAYOUT, msToX, stripPart, theme, xToMs, type View } from "./waveform";

/** What undo brings back: the project, and what was selected in which difficulty. */
interface Snapshot { project: ProjectFile; diffIndex: number; selection: string[]; element: EventRef | null }
type Panel = "preview" | "elements" | "song" | "checks";
const PANELS: readonly Panel[] = ["preview", "elements", "song", "checks"];
const DOCK_KEY = "mcs-dock", DOCK_W_KEY = "mcs-dock-width", DOCK_W = 400;

export class Editor {
  project: ProjectFile = newProject();
  projectPath: string | null = null;
  audioPath: string | null = null;
  diffIndex = 0;
  /** A long line being drawn in the timeline. */
  private lineDraft: { from: number; to: number; kind: DynamicsKind } | null = null;
  dirty = false;
  peaks: Float32Array | null = null;
  view: View = { startMs: -200, pxPerMs: 0.25 };
  readonly history = new History<Snapshot>();
  readonly engine = new AudioEngine(() => this.project.timing, () => this.notes);
  private hover?: { ms: number; lane: number; remove: boolean };
  private issues: ValidationIssue[] = [];
  private validateTimer: number | undefined;
  readonly canvas = $<HTMLCanvasElement>("#timeline");
  /** Selected notes of the current difficulty (noteKey). */
  readonly selection = new Set<string>();
  private clipboard: Note[] = [];
  /** The selected long line, circle or side change; notes are in `selection`. Never both. */
  element: EventRef | null = null;
  private selVersion = 0;
  private drag: { startMs: number; deltaMs: number } | null = null;
  /** Mouse button down on a note that is not selected: a click removes it, a drag moves it. */
  private press: { x: number; note: Note } | null = null;
  /** The A–B markers. Kept in the editor only, never in the project. */
  loop: LoopMarks = NO_LOOP;
  /** Open side panel, or null. */
  dock: Panel | null = "preview";
  /** Large preview with the timeline as a strip under it. */
  focusMode = false;
  readonly panel = new PreviewPanel((ref, add) => this.pickEvent(ref, add), (ref) => this.goTo(ref));
  private drawn: unknown[] = [];
  private overviewDrawn: unknown[] = [];
  private flagList: { issues: PlayIssue[]; flags: Array<{ t: number; bad: boolean }> } | null = null;
  private box: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private checks: { notes: Note[]; issues: PlayIssue[]; flags: Map<string, PlayIssueKind> } | null = null;
  /** Performers by song id, as saved by the app. */
  private ensembles: Record<string, EnsembleId> = {};
  private taps: number[] = [];
  private tapsOnAudio = false;
  private lastTapAt = 0;
  private tapTimer: number | undefined;
  /** Listening settings (volume, equaliser), kept in localStorage — not part of projects. */
  sound: SoundSettings = DEFAULT_SOUND;
  /** Thumbnails by cover path, so undo/redo of a cover change shows the right image. */
  private readonly coverThumbs = new Map<string, string>();

  get notes(): Note[] {
    return this.project.difficulties[this.diffIndex]?.notes ?? [];
  }

  get durationMs(): number {
    return this.project.audio?.durationMs ?? 0;
  }

  init(): void {
    this.bindToolbar();
    this.bindSound();
    this.bindCanvas();
    this.bindOverview();
    this.bindSelection();
    this.bindDock();
    this.bindKeys();
    this.panel.init();
    this.engine.onEnded = () => {
      this.refreshButtons();
      const result = this.panel.conducting ? this.panel.summary() : "";
      if (result) toast(`Conducting: ${result}`);
    };
    this.syncForm();
    this.applyLoop(); // also puts the loop's buttons into their empty state
    const tab = $("#tab-editor"), position = $("#position"), duration = $("#duration");
    const frame = () => {
      // one frame, one position: the timeline, the strip and the preview always show the same moment
      if (tab.classList.contains("active")) {
        if (this.engine.playing) this.follow();
        this.render();
        const p = fmt(this.engine.positionMs()), d = `/ ${fmt(this.durationMs)}`;
        if (position.textContent !== p) position.textContent = p;
        if (duration.textContent !== d) duration.textContent = d;
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    this.scheduleValidation();
  }

  // ------------------------------------------------------------ state changes

  private snapshot(): Snapshot {
    return { project: this.project, diffIndex: this.diffIndex, selection: [...this.selection], element: this.element };
  }

  /** Every edit goes through here so it is undoable. */
  private edit(mutator: (p: ProjectFile) => void): void {
    this.history.record(this.snapshot());
    const next: ProjectFile = JSON.parse(JSON.stringify(this.project));
    mutator(next);
    this.project = next;
    this.dirty = true;
    this.syncForm();
    this.scheduleValidation();
  }

  private restore(s: Snapshot | undefined): void {
    if (!s) return;
    this.project = s.project;
    // show what changed: its difficulty, and the selection it was made with
    this.diffIndex = Math.min(s.diffIndex, s.project.difficulties.length - 1);
    this.selection.clear();
    for (const k of s.selection) this.selection.add(k);
    this.element = s.element;
    this.dirty = true;
    this.applyLoop();
    this.syncForm();
    this.scheduleValidation();
  }

  undo(): void {
    this.restore(this.history.undo(this.snapshot()));
  }

  redo(): void {
    this.restore(this.history.redo(this.snapshot()));
  }

  async loadAudio(a: AudioFilePayload, keepNotes = true): Promise<void> {
    const buf = await this.engine.load(a.bytes);
    this.peaks = computePeaks(buf);
    this.audioPath = a.path || null; // no path: audio held only in memory (a game song), never exported
    const durationMs = Math.floor(buf.duration * 1000);
    const set = (p: ProjectFile) => {
      p.audio = { path: a.path || p.audio?.path || "audio", durationMs, sha256: p.audio?.sha256 ?? "" };
    };
    if (keepNotes) this.edit(set);
    else set(this.project);
    // the whole song when it is short; otherwise a beat is about 48 px wide, enough to tell notes apart
    const fit = (this.canvas.clientWidth - LAYOUT.gutter - 24) / Math.max(1, durationMs + 400);
    this.view = { startMs: -200, pxPerMs: Math.min(1, Math.max((48 * this.project.timing.bpm) / 60000, fit)) };
    this.applyLoop();
    $("#audio-name").textContent = `${a.name} · ${fmt(durationMs)}`;
    this.refreshButtons();
    this.syncForm();
  }

  // ------------------------------------------------------------ toolbar

  private bindToolbar(): void {
    $("#btn-new").onclick = () => {
      if (this.dirty && !confirm("Discard unsaved changes?")) return;
      this.engine.unload();
      this.project = newProject();
      this.diffIndex = 0;
      this.projectPath = null;
      this.audioPath = null;
      this.peaks = null;
      this.loop = NO_LOOP;
      this.applyLoop();
      this.history.clear();
      this.dirty = false;
      void window.mcs.clearAutosave();
      this.clearSelection();
      this.refreshButtons();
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
    $("#btn-game-songs").onclick = () => void this.openGameSongs();
    $("#game-songs-cancel").onclick = () => $<HTMLDialogElement>("#game-songs").close();
    $("#game-songs-open").onclick = () => void this.openGameSong($<HTMLSelectElement>("#game-songs-list").value);
    $("#game-songs-list").ondblclick = () => void this.openGameSong($<HTMLSelectElement>("#game-songs-list").value);
    $("#game-songs-filter").oninput = () => this.renderGameSongs();
    $("#btn-save").onclick = () => void this.save(false);
    $("#btn-saveas").onclick = () => void this.save(true);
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
    $("#btn-tap").onclick = () => this.tap();
    $("#btn-loop-a").onclick = () => this.setLoopPoint("a");
    $("#btn-loop-b").onclick = () => this.setLoopPoint("b");
    $("#btn-loop").onclick = () => this.toggleLoop();
    $("#btn-loop-clear").onclick = () => { this.loop = NO_LOOP; this.applyLoop(); };
    $("#btn-zoom-in").onclick = () => this.zoom(1.4);
    $("#btn-zoom-out").onclick = () => this.zoom(1 / 1.4);
    $("#btn-zoom-fit").onclick = () => this.zoomToFit();
    $("#btn-keys").onclick = () => $<HTMLDialogElement>("#keys").showModal();
    $("#keys-close").onclick = () => $<HTMLDialogElement>("#keys").close();
    $("#sel-mirror").onclick = () => this.mirrorSelection();
    $("#sel-accent2").onclick = () => this.styleSelection("accent2");
    $("#sel-accent3").onclick = () => this.styleSelection("accent3");
    $("#sel-normal").onclick = () => this.styleSelection("normal");
    $("#btn-set-side").onclick = () => this.setSideAtPlayhead(Number($<HTMLSelectElement>("#orc-side").value) as Side);
    $("#btn-line-yellow").onclick = () => this.addLineFromPanel("sustain");
    $("#btn-line-blue").onclick = () => this.addLineFromPanel("contain");
    $("#btn-add-dyn").onclick = () => this.addLineFromPanel($<HTMLSelectElement>("#orc-kind").value as DynamicsKind);
    $("#orc-cue").append(...CUE_INSTRUMENTS.map((i) => el("option", { value: i }, CUE_NAMES[i])));
    $("#btn-add-cue").onclick = () => this.addCue(this.engine.positionMs());
    $("#sel-copy").onclick = () => this.copySelection();
    $("#sel-delete").onclick = () => this.deleteSelection();
    $("#sel-clear").onclick = () => this.clearSelection();
    $("#btn-cover").onclick = async () => {
      const r = await window.mcs.openCover();
      if (!r.ok) return toast(r.error, "error");
      if (!r.value) return;
      this.coverThumbs.set(r.value.path, r.value.dataUrl);
      this.edit((p) => (p.cover = { path: r.value!.path }));
      toast("Cover set — it is packed into the exported ZIP and shown in the game");
    };
    $("#btn-cover-remove").onclick = () => this.edit((p) => (p.cover = null));
    $("#btn-export-top").onclick = () => {
      if (!this.issues.length) return void this.export(true);
      this.showPanel("checks");
      toast(`${this.issues.length} problem${this.issues.length === 1 ? "" : "s"} block the export — see Checks`, "warn");
    };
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
    $<HTMLSelectElement>("#difficulty").onchange = (e) => this.setDifficulty(Number((e.target as HTMLSelectElement).value));
    $("#btn-add-diff").onclick = () => {
      const input = $<HTMLInputElement>("#new-diff-id");
      const id = input.value.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) return toast("Id: lowercase letters, digits and hyphens", "error");
      input.value = "";
      if (this.project.difficulties.some((d) => d.id === id)) return toast("That difficulty already exists", "error");
      this.edit((p) => p.difficulties.push({ id, name: id[0]!.toUpperCase() + id.slice(1), level: 5, notes: [] }));
      this.setDifficulty(this.project.difficulties.length - 1);
    };
    $<HTMLInputElement>("#diff-level").onchange = (e) =>
      this.edit((p) => (p.difficulties[this.diffIndex]!.level = Number((e.target as HTMLInputElement).value)));
  }

  // ------------------------------------------------------------ sound settings

  private bindSound(): void {
    try {
      this.sound = sanitizeSound(JSON.parse(localStorage.getItem("mcs.sound") ?? "null"));
    } catch {
      this.sound = DEFAULT_SOUND;
    }
    for (const key of ["music", "bass", "mid", "treble", "clicks"] as const) {
      $<HTMLInputElement>(`#snd-${key}`).oninput = (e) => this.setSound({ ...this.sound, [key]: Number((e.target as HTMLInputElement).value) });
    }
    $("#snd-reset").onclick = () => this.setSound(DEFAULT_SOUND);
    this.setSound(this.sound);
  }

  /** Applies listening settings to the audio engine, the sliders and storage. */
  setSound(s: SoundSettings): void {
    this.sound = sanitizeSound(s);
    this.engine.applySound(this.sound);
    for (const key of ["music", "bass", "mid", "treble", "clicks"] as const) {
      const input = $<HTMLInputElement>(`#snd-${key}`);
      if (document.activeElement !== input) input.value = String(this.sound[key]);
      $(`#snd-${key}-v`).textContent = formatSound(key, this.sound[key]);
    }
    localStorage.setItem("mcs.sound", JSON.stringify(this.sound));
  }

  /** A file dropped on the editor (resolved by the main process). */
  async acceptDrop(r: DroppedResult): Promise<void> {
    if (r.kind === "audio") {
      try {
        await this.loadAudio(r.audio);
        toast(`Imported ${r.audio.name}`);
      } catch (e) {
        toast(`Cannot decode audio: ${(e as Error).message}`, "error");
      }
    } else if (r.kind === "project") {
      if (this.dirty && !confirm("Discard unsaved changes?")) return;
      await this.applyOpened(r.opened);
    } else if (r.kind === "cover") {
      this.coverThumbs.set(r.path, r.dataUrl);
      this.edit((p) => (p.cover = { path: r.path }));
      toast("Cover set");
    }
  }

  /** Opens an installed song from the Mod Manager as a new, unsaved project. */
  async openSong(id: string): Promise<void> {
    if (this.dirty && !confirm("Discard unsaved changes?")) return;
    const r = await window.mcs.openSongInEditor(id);
    if (!r.ok) return toast(openError(r), "error");
    await this.applyOpened(r.value);
  }

  /** Saves the project; true when it is on disk (false: cancelled or failed). */
  async save(saveAs: boolean): Promise<boolean> {
    const r = await window.mcs.saveProject(this.project, this.projectPath, this.audioPath, saveAs);
    if (!r.ok) {
      toast(r.error, "error");
      return false;
    }
    if (!r.value) return false;
    this.projectPath = r.value.path;
    if (this.project.audio && r.value.project.audio) this.project.audio.sha256 = r.value.project.audio.sha256;
    this.dirty = false;
    this.autosaved = this.project;
    toast(`Saved ${r.value.path}`);
    return true;
  }

  // ------------------------------------------------------------ Maestro's own songs (study copies)

  private gameSongs: Array<{ track: string; title: string; composer: string; collection: string }> | null = null;

  async openGameSongs(): Promise<void> {
    const dlg = $<HTMLDialogElement>("#game-songs");
    if (!dlg.open) dlg.showModal();
    if (!this.gameSongs) {
      $("#game-songs-state").textContent = "Reading the game's songs…";
      const r = await window.mcs.gameListOriginalSongs();
      if (!r.ok) {
        $("#game-songs-state").textContent = r.error;
        return;
      }
      this.gameSongs = r.value;
    }
    $("#game-songs-state").textContent = `${this.gameSongs.length} songs in your Maestro`;
    this.renderGameSongs();
  }

  private renderGameSongs(): void {
    const q = $<HTMLInputElement>("#game-songs-filter").value.trim().toLowerCase();
    const list = (this.gameSongs ?? []).filter((x) => !q || `${x.title} ${x.composer} ${x.collection}`.toLowerCase().includes(q));
    $("#game-songs-list").replaceChildren(...list.map((x) => {
      const o = el("option", { value: x.track }, `${x.title} — ${x.composer || "?"}${x.collection === "Base game" ? "" : `  [${x.collection}]`}`);
      return o;
    }));
    const sel = $<HTMLSelectElement>("#game-songs-list");
    if (list.length && !sel.value) sel.selectedIndex = 0;
  }

  async openGameSong(track: string): Promise<void> {
    if (!track) return;
    if (this.dirty && !confirm("Discard unsaved changes?")) return;
    $("#game-songs-state").textContent = "Opening…";
    const r = await window.mcs.gameOpenOriginalSong(track);
    if (!r.ok) {
      $("#game-songs-state").textContent = r.error;
      return;
    }
    $<HTMLDialogElement>("#game-songs").close();
    await this.applyOpened(r.value);
    // show the hardest chart first: it has the most of everything
    const expert = this.project.difficulties.findIndex((d) => d.id === "expert");
    if (expert >= 0) this.setDifficulty(expert);
  }

  // ------------------------------------------------------------ autosave (crash recovery)

  private autosaved: ProjectFile | null = null;

  /** Every 30 s, a recovery copy of unsaved changes (not the user's project file). */
  startAutosave(): void {
    window.setInterval(() => {
      if (!this.dirty || this.autosaved === this.project) return;
      this.autosaved = this.project;
      void window.mcs.autosaveProject(this.project, this.audioPath, this.projectPath);
    }, 30_000);
  }

  /** Offers to restore unsaved work left by a crash or forced close. */
  async offerRecovery(): Promise<void> {
    const r = await window.mcs.getRecovery();
    if (!r) return;
    const when = new Date(r.savedAt).toLocaleString();
    if (!confirm(`Unsaved work${r.title ? ` on “${r.title}”` : ""} from ${when} was found (the app was closed without saving).\n\nRestore it?`)) {
      void window.mcs.clearAutosave();
      return;
    }
    const o = await window.mcs.openRecovery();
    if (!o.ok) return void toast(`Cannot restore: ${o.error}`, "error");
    await this.applyOpened(o.value);
    this.dirty = true; // not saved anywhere yet: Save asks where to keep it
    this.autosaved = this.project;
    await window.mcs.autosaveProject(this.project, this.audioPath, null); // keep the copy until it is saved
    toast(r.originalPath ? `Restored unsaved work — it came from ${r.originalPath}; use Save As to replace it` : "Restored unsaved work — use Save to keep it", "warn");
  }

  private async applyOpened(o: OpenedProject): Promise<void> {
    this.engine.unload();
    const lowNotes = dropLowNotes(o.project.difficulties);
    this.project = o.project;
    this.projectPath = o.path;
    this.diffIndex = 0;
    this.history.clear();
    this.peaks = null;
    this.audioPath = null;
    this.loop = NO_LOOP;
    this.applyLoop();
    this.clearSelection();
    this.refreshButtons();
    void this.loadEnsembles();
    await window.mcs.clearAutosave(); // a different project replaces the unsaved one (the user agreed to discard it)
    if (o.project.cover && o.coverDataUrl) this.coverThumbs.set(o.project.cover.path, o.coverDataUrl);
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
    if (lowNotes) toast(`Left out ${lowNotes} small blue (low) note${lowNotes === 1 ? "" : "s"}: the editor does not use them. The file itself changes only when you save.`, "warn");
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
    const all = $<HTMLSelectElement>("#automap-target").value === "all";
    const targets: Array<{ id: string; name: string; level: number; density: Density }> = all
      ? [{ id: "easy", name: "Easy", level: 3, density: "easy" }, { id: "normal", name: "Normal", level: 6, density: "normal" }, { id: "hard", name: "Hard", level: 9, density: "hard" }]
      : [{ ...this.project.difficulties[this.diffIndex]!, density }];
    const replaced = targets.map((t) => this.project.difficulties.find((d) => d.id === t.id)).filter((d) => d && d.notes.length);
    if (replaced.length && !confirm(`Replace the notes${$<HTMLInputElement>("#automap-elements").checked ? ", long lines and circles" : ""} in ${replaced.map((d) => `${d!.name} (${d!.notes.length})`).join(", ")} with generated ones? (Ctrl+Z undoes it)`)) return;
    const btn = $<HTMLButtonElement>("#btn-automap");
    btn.disabled = true;
    btn.textContent = "Analysing…";
    await new Promise((r) => setTimeout(r, 30)); // let the button repaint before the analysis blocks the thread
    try {
      const channels = Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c));
      const analysis = analyzeOnsets(mixToMono(channels), buf.sampleRate);
      const timing = { ...this.project.timing };
      const tempo = detect ? estimateTempo(analysis) : undefined;
      if (tempo) Object.assign(timing, { bpm: tempo.bpm, offsetMs: tempo.offsetMs });
      const unsure = tempo !== undefined && !tempo.certain;
      const elements = $<HTMLInputElement>("#automap-elements").checked;
      const generated = targets.map((t) => {
        const notes = autoMap(analysis, timing, { density: t.density, durationMs: this.durationMs });
        const sides = this.project.difficulties.find((d) => d.id === t.id)?.sides;
        return { ...t, notes, extra: elements ? autoElements(analysis, timing, { density: t.density, durationMs: this.durationMs, notes, sides }) : undefined };
      });
      this.edit((p) => {
        p.timing = timing;
        for (const g of generated) {
          const d = p.difficulties.find((x) => x.id === g.id);
          if (d) Object.assign(d, { notes: g.notes }, g.extra);
          else p.difficulties.push({ id: g.id, name: g.name, level: g.level, notes: g.notes, ...g.extra });
        }
      });
      this.clearSelection();
      ($("#automap") as HTMLDetailsElement).open = false;
      const total = generated.reduce((n, g) => n + g.notes.length, 0);
      const what = generated.length > 1 ? generated.map((g) => `${g.name} ${g.notes.length}`).join(", ") + " notes" : `${total} notes`;
      const sum = (k: "dynamics" | "cues") => generated.reduce((n, g) => n + (g.extra?.[k].length ?? 0), 0);
      const extras = elements ? `, ${sum("dynamics")} long lines, ${sum("cues")} circles` : "";
      toast(total ? `Placed ${what}${extras}${detect ? ` at ${unsure ? "about " : ""}${timing.bpm} BPM (offset ${timing.offsetMs} ms)` : ""} — ${unsure ? "the tempo is uncertain, please check it with the metronome" : "listen through and adjust"}` : "No clear note onsets were found in this audio", total && !unsure ? "info" : "warn");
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
      toast(`Exported ${r.value.fileName}`);
    }
  }

  togglePlay(): void {
    if (!this.engine.buffer) return toast("Import a song first", "warn");
    if (this.engine.playing) this.engine.pause();
    else void this.engine.play().then(() => this.refreshButtons()); // the audio device may still have to wake up
    this.refreshButtons();
  }

  // ------------------------------------------------------------ loop

  /** Puts the loop start or end at the playhead. Set the wrong way round, the two markers change places. */
  setLoopPoint(which: "a" | "b", ms = this.engine.positionMs()): void {
    if (!this.engine.buffer) return toast("Import a song first", "warn");
    const first = this.loop.a === null || this.loop.b === null;
    let next: LoopMarks = { ...this.loop, [which]: Math.round(Math.max(0, Math.min(ms, this.durationMs))) };
    if (next.a !== null && next.b !== null && next.a > next.b) {
      next = { ...next, a: next.b, b: next.a };
      toast("B was before A, so they changed places");
    }
    const complete = next.a !== null && next.b !== null;
    if (complete && !loopRange(next, this.durationMs)) {
      toast(loopProblem(next, this.durationMs), "warn");
      next.on = false;
    } else if (complete && first) next.on = true; // the second marker starts the loop
    this.loop = next;
    this.applyLoop();
  }

  toggleLoop(): void {
    const problem = loopProblem(this.loop, this.durationMs);
    if (problem) return toast(`${problem} (keys [ and ])`, "warn");
    this.loop = { ...this.loop, on: !this.loop.on };
    this.applyLoop();
  }

  /** Loops the selected events with a beat before and after them, from beat to beat. */
  loopSelection(): void {
    const span = this.selectionSpan();
    if (!span) return toast("Select something first (Shift+drag on the timeline, or a click in the preview)", "warn");
    const beat = 60000 / this.project.timing.bpm, off = this.project.timing.offsetMs;
    const a = off + (Math.floor((span.from - off) / beat + 1e-3) - 1) * beat, b = off + (Math.ceil((span.to - off) / beat - 1e-3) + 1) * beat;
    this.loop = { a: Math.round(Math.max(0, a)), b: Math.round(Math.min(this.durationMs, b)), on: true };
    this.applyLoop();
    if (!this.engine.playing) this.engine.seek(this.loop.a!);
  }

  /** Hands the loop to the audio engine and shows its state. */
  private applyLoop(): void {
    const range = loopRange(this.loop, this.durationMs);
    if (!range && this.loop.on) this.loop = { ...this.loop, on: false };
    this.engine.setLoop(this.loop.on ? range : null);
    const { a, b, on } = this.loop;
    $(".loop").classList.toggle("on", on);
    $("#btn-loop").setAttribute("aria-pressed", String(on));
    $("#btn-loop-a").classList.toggle("active", a !== null);
    $("#btn-loop-b").classList.toggle("active", b !== null);
    $("#btn-loop-a").title = a === null ? "Loop start here (key [ )" : `Loop starts at ${fmt(a)} · click to move it here (key [ )`;
    $("#btn-loop-b").title = b === null ? "Loop end here (key ] )" : `Loop ends at ${fmt(b)} · click to move it here (key ] )`;
    $("#btn-loop-clear").style.visibility = a === null && b === null ? "hidden" : ""; // keeps its place: the bar must not jump
    $("#loop-range").textContent = a === null && b === null ? "" : `${a === null ? "–" : fmt(a)} – ${b === null ? "–" : fmt(b)}`;
  }

  // ------------------------------------------------------------ difficulty, panels, focus

  /** Shows another difficulty everywhere; the position, the zoom and the loop stay. */
  setDifficulty(index: number): void {
    if (!this.project.difficulties[index]) return;
    this.diffIndex = index;
    this.selection.clear();
    this.element = null;
    this.syncForm();
  }

  showPanel(p: Panel | null): void {
    if (this.focusMode && p !== "preview") this.setFocus(false);
    this.dock = p;
    localStorage.setItem(DOCK_KEY, p ?? "");
    this.panel.open = p === "preview";
    $("#dock").hidden = $("#splitter").hidden = p === null;
    for (const id of PANELS) {
      $(`#panel-${id}`).classList.toggle("active", id === p);
      const b = $(`#rail [data-panel="${id}"]`);
      b.classList.toggle("active", id === p);
      b.setAttribute("aria-pressed", String(id === p));
    }
    if (p === "preview") void this.loadEnsembles();
  }

  /** P: opens or closes the preview beside the timeline. Playback, zoom and selection are left alone. */
  togglePreview(): void {
    this.showPanel(this.dock === "preview" ? null : "preview");
  }

  setFocus(on: boolean): void {
    if (on && this.dock !== "preview") this.showPanel("preview");
    this.focusMode = on;
    $("#workspace").classList.toggle("focus", on);
    const b = $("#btn-focus");
    b.setAttribute("aria-pressed", String(on));
    b.textContent = on ? "⤡ Edit" : "⤢ Focus";
    this.hover = undefined;
  }

  private bindDock(): void {
    const stored = localStorage.getItem(DOCK_KEY);
    for (const id of PANELS) $(`#rail [data-panel="${id}"]`).onclick = () => this.showPanel(this.dock === id ? null : id);
    $("#btn-focus").onclick = () => this.setFocus(!this.focusMode);
    const split = $("#splitter"), space = $("#workspace");
    const width = (px: number | null) => {
      const w = px === null ? null : Math.round(Math.max(300, Math.min(px, space.clientWidth * 0.62)));
      if (w === null) space.style.removeProperty("--dock");
      else space.style.setProperty("--dock", `${w}px`);
      localStorage.setItem(DOCK_W_KEY, String(w ?? DOCK_W));
    };
    const saved = Number(localStorage.getItem(DOCK_W_KEY));
    if (saved >= 300) space.style.setProperty("--dock", `${saved}px`);
    split.onpointerdown = (e) => {
      split.setPointerCapture(e.pointerId);
      split.classList.add("dragging");
    };
    split.onpointermove = (e) => { if (split.classList.contains("dragging")) width(space.getBoundingClientRect().right - $("#rail").clientWidth - e.clientX); };
    split.onpointerup = () => split.classList.remove("dragging");
    split.ondblclick = () => width(null);
    split.onkeydown = (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.stopPropagation();
      width($("#dock").clientWidth + (e.key === "ArrowLeft" ? 20 : -20));
    };
    this.showPanel(stored === "" ? null : PANELS.includes(stored as Panel) ? (stored as Panel) : "preview");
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
    $("#pb-title").textContent = p.meta.title || "Untitled song";
    $("#pb-artist").textContent = p.meta.artist;
    $(".song-id").title = `${p.meta.title} — ${p.meta.artist}`;
    $("#pb-dirty").hidden = !this.dirty;
    // an empty project has one thing to do; what needs a song waits for it
    const song = !!this.peaks;
    $("#btn-audio").classList.toggle("primary", !song);
    for (const id of ["play", "stop", "loop-a", "loop-b", "loop", "zoom-in", "zoom-out", "zoom-fit", "automap", "export-top"]) $<HTMLButtonElement>(`#btn-${id}`).disabled = !song;
    $("#diff-tabs").replaceChildren(...p.difficulties.map((d, i) => {
      const b = button("", () => this.setDifficulty(i), i === this.diffIndex ? "active" : "");
      b.append(d.name, el("small", {}, String(d.notes.length)));
      b.title = `${d.name}: level ${d.level}, ${d.notes.length} notes`;
      b.setAttribute("aria-pressed", String(i === this.diffIndex));
      return b;
    }));
    const sel = $<HTMLSelectElement>("#difficulty");
    sel.replaceChildren(...p.difficulties.map((d, i) => el("option", { value: String(i) }, `${d.name} (${d.notes.length})`)));
    sel.value = String(this.diffIndex);
    set("#diff-level", p.difficulties[this.diffIndex]?.level ?? 1);
    $<HTMLButtonElement>("#btn-undo").disabled = !this.history.canUndo;
    $<HTMLButtonElement>("#btn-redo").disabled = !this.history.canRedo;
    document.title = `${this.dirty ? "• " : ""}${p.meta.title} — Maestro Custom Songs`;
    const d = p.difficulties[this.diffIndex];
    $("#note-count").textContent = `${this.notes.length} note${this.notes.length === 1 ? "" : "s"} in ${d?.name ?? "—"}`;
    // the selection follows the notes; drop keys whose notes are gone (undo, delete, other difficulty)
    const present = new Set(this.notes.map(noteKey));
    for (const k of [...this.selection]) if (!present.has(k)) this.selection.delete(k);
    if (this.selection.size) this.element = null;
    else if (this.element && !this.hasElement(this.element)) this.element = null;
    this.renderSelection();
    this.renderMaestroChecks();
    const thumb = p.cover ? this.coverThumbs.get(p.cover.path) : undefined;
    const img = $<HTMLImageElement>("#cover-img");
    img.hidden = !thumb;
    if (thumb && img.src !== thumb) img.src = thumb;
    $("#cover-none").hidden = !!p.cover;
    $("#cover-none").textContent = "No cover — the game gets a generated one";
    $("#btn-cover-remove").hidden = !p.cover;
    if (p.cover && !thumb) { $("#cover-none").hidden = false; $("#cover-none").textContent = p.cover.path; }
    this.renderOrchestra();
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
    box.replaceChildren(...this.issues.slice(0, 50).map((i) => {
      const target = issueTarget(this.project, i.path);
      const row = eventRow(target ? fmt(target.ref.t) : "", i.message, target ? () => this.goTo(target.ref, target.diffIndex) : undefined);
      row.title = `${i.code} · ${i.path}${target ? " — click to go there" : ""}`;
      if (target) row.append(el("span", { class: "muted" }, this.project.difficulties[target.diffIndex]!.name));
      return row;
    }));
    this.renderBadge();
    for (const id of ["#btn-export", "#btn-export-noaudio"]) $<HTMLButtonElement>(id).disabled = !ok;
  }

  // ------------------------------------------------------------ canvas

  private follow(): void {
    if (this.drag || this.box || this.lineDraft || this.press) return; // not while the user is drawing
    const w = this.canvas.clientWidth;
    const x = msToX(this.view, this.engine.positionMs());
    if (x > w * 0.75 || x < LAYOUT.gutter) this.view.startMs = this.engine.positionMs() - ((w - LAYOUT.gutter) * 0.25) / this.view.pxPerMs;
  }

  /** Any event under a point of the timeline. */
  private eventAt(x: number, y: number): EventRef | undefined {
    if (!this.peaks || inGutter(x)) return undefined;
    const ms = xToMs(this.view, x), lane = laneAt(y), part = stripPart(y);
    if (lane !== undefined) {
      const n = this.noteAt(ms, lane);
      return n && { kind: "note", t: n.t, lane: n.lane };
    }
    if (part === "side") {
      const s = [...this.sides].reverse().find((v) => v.t <= ms);
      return s && { kind: "side", t: s.t };
    }
    if (part !== "line" && part !== "cue") return undefined;
    const i = this.stripItemAt(part, ms);
    if (i < 0) return undefined;
    return part === "line" ? { kind: "line", t: this.dynamics[i]!.t, what: this.dynamics[i]!.kind } : { kind: "circle", t: this.cues[i]!.t };
  }

  /** The note a click at (ms, lane) would hit, if any. */
  private noteAt(ms: number, lane: number): Note | undefined {
    // a click that would snap onto an existing note means that note, even if the cursor is a little off it
    const snapped = snapMs(this.project.timing, ms);
    const exact = this.focusMode ? undefined : this.notes.find((n) => n.lane === lane && n.t === snapped);
    if (exact) return exact;
    const tol = (this.focusMode ? 6 : 18) / this.view.pxPerMs;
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
    const positionMs = this.engine.positionMs();
    this.renderTimeline(positionMs);
    this.renderOverview(positionMs);
    if (!this.panel.open) return;
    const p = this.project, d = p.difficulties[this.diffIndex];
    this.panel.render({
      notes: this.notes, sides: this.sides, dynamics: this.dynamics, cues: this.cues, timing: p.timing, positionMs, playing: this.engine.playing, epoch: this.engine.epoch, loop: this.engine.looping ? loopRange(this.loop, this.durationMs) : null,
      hasAudio: !!this.engine.buffer, audioMissing: !this.engine.buffer && !!p.audio, difficulty: d?.name ?? "—", title: p.meta.title, artist: p.meta.artist, ensemble: this.ensemble,
      selected: (key) => this.isSelected(key), selectionId: this.selectionId,
    });
  }

  private renderTimeline(positionMs: number): void {
    const c = this.canvas, p = this.project;
    fitLayout(c.clientHeight, this.focusMode);
    // while nothing moves and nothing changes the picture is kept
    const state = [this.view.startMs, this.view.pxPerMs, positionMs, c.clientWidth, c.clientHeight, window.devicePixelRatio, theme, this.focusMode, this.peaks, this.notes, this.sides, this.dynamics, this.cues, p.timing.bpm, p.timing.offsetMs, p.timing.snap, this.durationMs, this.hover?.ms, this.hover?.lane, this.hover?.remove, this.selectionId, this.drag?.deltaMs, this.box && `${this.box.x1}:${this.box.y1}`, this.lineDraft?.to, this.loop];
    if (state.length === this.drawn.length && state.every((v, i) => v === this.drawn[i])) return;
    this.drawn = state;
    draw(c, {
      sides: this.sides,
      dynamics: this.dynamics,
      cues: this.cues,
      lineDraft: this.lineDraft ? this.draftLine(this.lineDraft) : undefined,
      view: this.view,
      peaks: this.peaks,
      durationMs: this.durationMs,
      timing: p.timing,
      notes: this.notes,
      positionMs,
      hover: this.drag || this.box ? undefined : this.hover,
      selected: this.selection,
      flagged: this.maestroChecks().flags,
      box: this.box ?? undefined,
      dragDeltaMs: this.drag?.deltaMs,
      element: this.element ? refKey(this.element) : undefined,
      loop: this.loop,
      looping: this.loop.on,
    });
  }

  private renderOverview(positionMs: number): void {
    const c = this.overview, { issues } = this.maestroChecks();
    if (this.flagList?.issues !== issues) this.flagList = { issues, flags: issues.map((i) => ({ t: i.t, bad: blocksGame(i) })) };
    const state = [this.notes, this.durationMs, positionMs, this.view.startMs, this.view.pxPerMs, this.canvas.clientWidth, c.clientWidth, window.devicePixelRatio, theme, this.flagList, this.loop];
    if (state.every((v, i) => v === this.overviewDrawn[i]) && this.overviewDrawn.length) return;
    this.overviewDrawn = state;
    drawOverview(c, { notes: this.notes, durationMs: this.peaks ? this.durationMs : 0, positionMs, view: this.view, timelineW: this.canvas.clientWidth, flags: this.flagList.flags, loop: this.loop });
  }

  /** Song time that fits on the timeline. */
  private get spanMs(): number {
    return (this.canvas.clientWidth - LAYOUT.gutter) / this.view.pxPerMs;
  }

  private scrollTo(startMs: number): void {
    const span = this.spanMs;
    this.view.startMs = Math.max(-span * 0.5, Math.min(startMs, Math.max(0, this.durationMs - span * 0.2)));
  }

  /** Zooms and keeps the time at `x` in its place (without `x`: the playhead, or the middle when it is out of view). */
  private zoom(factor: number, x?: number): void {
    const head = msToX(this.view, this.engine.positionMs()), w = this.canvas.clientWidth;
    const at = Math.max(LAYOUT.gutter, x ?? (head > LAYOUT.gutter && head < w ? head : (w + LAYOUT.gutter) / 2));
    const anchor = xToMs(this.view, at);
    this.view.pxPerMs = Math.min(4, Math.max(0.005, this.view.pxPerMs * factor));
    this.scrollTo(anchor - (at - LAYOUT.gutter) / this.view.pxPerMs);
  }

  zoomToFit(): void {
    const loop = this.loop.on ? loopRange(this.loop, this.durationMs) : null, room = this.canvas.clientWidth - LAYOUT.gutter - 24;
    const from = loop?.fromMs ?? 0, len = loop ? loop.toMs - loop.fromMs : this.durationMs;
    if (!len) return;
    this.view.pxPerMs = Math.min(4, Math.max(0.005, room / len));
    this.view.startMs = from - 12 / this.view.pxPerMs;
  }

  /** Brings a time into view if it is not there; while the music plays the playhead stays in view as well. */
  private reveal(ms: number): void {
    const x = msToX(this.view, ms), w = this.canvas.clientWidth;
    if (x >= LAYOUT.gutter + 16 && x <= w - 24) return;
    this.scrollTo(this.engine.playing ? this.engine.positionMs() - this.spanMs * 0.05 : ms - this.spanMs * 0.3);
  }

  // ------------------------------------------------------------ Maestro checks

  /** Maestro play checks of the current difficulty, recomputed only when its notes change. */
  maestroChecks(): { issues: PlayIssue[]; flags: Map<string, PlayIssueKind> } {
    if (this.checks?.notes !== this.notes) {
      const issues = maestroIssues(this.notes);
      const flags = new Map<string, PlayIssueKind>();
      for (const i of issues) if (!flags.has(`${i.t}:${i.lane}`) || blocksGame(i)) flags.set(`${i.t}:${i.lane}`, i.kind);
      this.checks = { notes: this.notes, issues, flags };
    }
    return this.checks;
  }

  private renderMaestroChecks(): void {
    const { issues, flags } = this.maestroChecks();
    const extra: ElementIssue[] = elementIssues({ notes: this.notes, sides: this.sides, dynamics: this.dynamics, cues: this.cues });
    const blocking = [...flags.values()].filter((k) => k !== "dense" && k !== "style").length;
    const dense = [...flags.values()].filter((k) => k === "dense" || k === "style").length + extra.length;
    const w = $("#maestro-warnings");
    const warn = `${dense} warning${dense === 1 ? "" : "s"} (very dense or unusual)`;
    w.textContent = blocking ? `⚠ ${blocking} note${blocking === 1 ? "" : "s"} Maestro can't play` + (dense ? ` · ${warn}` : "") : dense ? `⚠ ${warn}` : "";
    w.className = `maestro-warnings${blocking ? "" : " dense"}`;
    this.blocking = blocking;
    this.warnings = dense;
    const seen = new Set<string>();
    const rows = issues.filter((i) => { const k = `${i.kind}:${i.t}`; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 60);
    const extraRows = extra.slice(0, 20).map((i) => {
      const line = this.dynamics.find((d) => d.t === i.t), ref: EventRef = /circle/.test(i.message) && !/long line (lies|starts)/.test(i.message) ? { kind: "circle", t: i.t } : { kind: "line", t: i.t, what: line?.kind ?? "sustain" };
      const li = eventRow(fmt(i.t), i.message, () => this.goTo(ref));
      li.classList.add("dense");
      return li;
    });
    $("#maestro-list").replaceChildren(...extraRows, ...rows.map((i) => {
      const li = eventRow(fmt(i.t), `${LANES[i.lane]!.name}: ${i.message}`, () => this.goTo({ kind: "note", t: i.t, lane: i.lane }));
      if (!blocksGame(i)) li.classList.add("dense");
      return li;
    }));
    this.renderBadge();
  }

  private blocking = 0;
  private warnings = 0;

  /** The number on the Checks button: everything that wants a look, red when something blocks. */
  private renderBadge(): void {
    const n = this.issues.length + this.blocking + this.warnings, b = $("#checks-badge");
    b.hidden = n === 0 || (!this.peaks && !this.notes.length); // an empty project is not a mistake
    b.textContent = n > 99 ? "99+" : String(n);
    b.className = `count-badge${this.issues.length + this.blocking ? " bad" : ""}`;
  }

  // ------------------------------------------------------------ selection

  private setNotes(notes: Note[], select?: Set<string>): void {
    this.edit((p) => (p.difficulties[this.diffIndex]!.notes = notes));
    if (select) { this.selection.clear(); for (const k of select) this.selection.add(k); this.syncForm(); }
  }

  selectAll(): void {
    this.selection.clear();
    for (const n of this.notes) this.selection.add(noteKey(n));
    this.syncForm();
  }

  clearSelection(): void {
    this.selection.clear();
    this.element = null;
    this.syncForm();
  }

  /** Selects one event, whatever kind it is. `add` adds a note to the selected ones, or takes it out. */
  select(ref: EventRef, add = false): void {
    if (ref.kind === "note") {
      const key = noteKey(ref), had = this.selection.has(key);
      if (!add) this.selection.clear();
      if (add && had) this.selection.delete(key);
      else this.selection.add(key);
      this.element = null;
    } else {
      this.selection.clear();
      this.element = ref;
    }
    this.syncForm();
  }

  /** True for the refKey of a selected event; the preview asks for each event it draws. */
  isSelected(key: string): boolean {
    return key.startsWith("note:") ? this.selection.has(key.slice(5)) : !!this.element && refKey(this.element) === key;
  }

  private get selectionId(): string {
    return `${this.selVersion}:${this.selection.size}:${this.element ? refKey(this.element) : ""}`;
  }

  /** A click in the preview: the same selection as on the timeline, which scrolls there. The playback stays. */
  private pickEvent(ref: EventRef | undefined, add: boolean): void {
    if (!ref) {
      if (!add && (this.selection.size || this.element)) this.clearSelection();
      return;
    }
    this.select(ref, add);
    this.reveal(ref.t);
  }

  /** Selects an event and moves the playback to it. */
  goTo(ref: EventRef, diffIndex = this.diffIndex): void {
    if (diffIndex !== this.diffIndex) this.setDifficulty(diffIndex);
    this.select(ref);
    this.engine.seek(ref.t);
    this.reveal(ref.t);
  }

  /** From the first selected event to the last, or null. */
  private selectionSpan(): { from: number; to: number } | null {
    if (this.element) {
      const l = this.selectedLine();
      return { from: this.element.t, to: l ? l.endT : this.element.t };
    }
    const ts = this.notes.filter((n) => this.selection.has(noteKey(n)));
    return ts.length ? { from: Math.min(...ts.map((n) => n.t)), to: Math.max(...ts.map((n) => n.t + (n.durationMs ?? 0))) } : null;
  }

  private selectedLine(): Dynamics | undefined {
    const e = this.element;
    return e?.kind === "line" ? this.dynamics.find((d) => d.t === e.t && d.kind === e.what) : undefined;
  }

  private hasElement(e: EventRef): boolean {
    return e.kind === "line" ? !!this.selectedLine() : e.kind === "circle" ? this.cues.some((c) => c.t === e.t) : e.kind === "side" && this.sides.some((x) => x.t === e.t);
  }

  /** A move by whole grid steps; an event that sits on the grid lands on it again, without adding up rounding errors. */
  private gridDelta(t: number, steps: number): number {
    const timing = this.project.timing, step = 60000 / timing.bpm / timing.snap;
    return Math.abs(snapMs(timing, t) - t) <= 1 ? snapMs(timing, t + steps * step) - t : Math.round(steps * step);
  }

  /** Moves the selected events one grid step (keys , and . ). */
  nudge(steps: number): void {
    const e = this.element;
    if (e) {
      const by = this.gridDelta(e.t, steps), line = this.selectedLine(), t = e.t + by;
      if (!by || t < 0 || (line ? line.endT : e.t) + by > this.durationMs) return toast("That would leave the song", "warn");
      if (e.kind === "line" && this.dynamics.some((d) => d !== line && t < Math.max(d.endT, d.t + 1) && Math.max(line!.endT + by, t + 1) > d.t)) return toast("Another long line is in the way", "warn");
      if ((e.kind === "circle" && this.cues.some((c) => c.t === t)) || (e.kind === "side" && this.sides.some((x) => x.t === t))) return toast("There is already one at that time", "warn");
      this.edit((p) => {
        const d = p.difficulties[this.diffIndex]!;
        if (e.kind === "line") d.dynamics = sortDynamics((d.dynamics ?? []).map((x) => (x.t === e.t && x.kind === e.what ? { ...x, t, endT: x.endT + by } : x)));
        else if (e.kind === "circle") d.cues = sortCues((d.cues ?? []).map((c) => (c.t === e.t ? { ...c, t } : c)));
        else d.sides = sortSides((d.sides ?? []).map((x) => (x.t === e.t ? { ...x, t } : x)));
        this.element = { ...e, t };
      });
      return this.reveal(t);
    }
    const first = this.notes.find((n) => this.selection.has(noteKey(n)));
    if (!first) return;
    this.moveNotes(this.gridDelta(first.t, steps));
  }

  private moveNotes(deltaMs: number): void {
    if (!deltaMs) return;
    const moved = shiftNotes(this.notes, this.selection, deltaMs, this.durationMs);
    if (!moved) return toast("Some selected notes would leave the song", "warn");
    this.setNotes(moved.notes, moved.keys);
    const span = this.selectionSpan();
    if (span) this.reveal(deltaMs < 0 ? span.from : span.to);
  }

  /** The bar under the timeline: what is selected, and what can be done with it. */
  private renderSelection(): void {
    this.selVersion++;
    const e = this.element, n = this.selection.size, line = this.selectedLine(), timing = this.project.timing;
    $("#selection-bar").hidden = !n && !e;
    $("#context-hint").hidden = !!n || !!e || !this.peaks;
    $("#sel-notes").hidden = !n;
    $("#sel-line").hidden = !line;
    $("#sel-circle").hidden = e?.kind !== "circle";
    $("#sel-side").hidden = e?.kind !== "side";
    if (!n && !e) return;
    const at = (t: number) => { const b = barBeat(timing, t); return `${fmt(t)}${b ? ` · bar ${b.bar}.${b.beat}` : ""}`; };
    const one = n === 1 ? this.notes.find((x) => this.selection.has(noteKey(x))) : undefined;
    $("#selection-count").textContent = one ? `${LANES[one.lane]!.arrow} ${LANES[one.lane]!.name} ${at(one.t)}` : n ? `${n} notes selected` : line ? `▬ Line ${fmt(line.t)}` : e!.kind === "circle" ? `◎ Circle ${at(e!.t)}` : `Side change ${at(e!.t)}`;
    for (const [id, accent] of [["#sel-normal", undefined], ["#sel-accent2", 2], ["#sel-accent3", 3]] as const) $(id).setAttribute("aria-pressed", String(!!one && one.type === "tap" && one.accent === accent));
    if (line) {
      $<HTMLSelectElement>("#sel-line-kind").value = line.kind;
      $<HTMLSelectElement>("#sel-line-side").value = String(line.side ?? sideAt(this.sides, line.t));
      const beats = $<HTMLInputElement>("#sel-line-beats");
      if (document.activeElement !== beats) beats.value = String(Math.round(((line.endT - line.t) / (60000 / timing.bpm)) * 100) / 100);
      beats.disabled = line.kind === "cut";
    }
    if (e?.kind === "circle") $<HTMLSelectElement>("#sel-circle-who").value = this.cues.find((c) => c.t === e.t)?.instrument ?? "tutti";
    if (e?.kind === "side") $<HTMLSelectElement>("#sel-side-to").value = String(this.sides.find((x) => x.t === e.t)?.side ?? 90);
  }

  private bindSelection(): void {
    $("#sel-line-kind").append(...DYNAMICS_KINDS.map((k) => el("option", { value: k, title: DYNAMICS_LOOK[k].label }, DYNAMICS_LOOK[k].short)));
    for (const id of ["#sel-line-side", "#sel-side-to"]) $(id).append(...SIDES.map((x) => el("option", { value: String(x) }, SIDE_NAMES[x])));
    $("#sel-circle-who").append(...CUE_INSTRUMENTS.map((i) => el("option", { value: i }, CUE_NAMES[i])));
    const line = (change: (d: Dynamics) => Dynamics) => {
      const old = this.selectedLine();
      if (!old) return;
      const next = change(old);
      if (next.endT > this.durationMs) return toast("That is past the end of the song", "warn"), this.syncForm();
      if (this.dynamics.some((d) => d !== old && next.t < Math.max(d.endT, d.t + 1) && Math.max(next.endT, next.t + 1) > d.t)) return toast("Another long line is in the way", "warn"), this.syncForm();
      this.edit((p) => {
        const d = p.difficulties[this.diffIndex]!;
        d.dynamics = sortDynamics((d.dynamics ?? []).map((x) => (x.t === old.t && x.kind === old.kind ? next : x)));
        this.element = { kind: "line", t: next.t, what: next.kind };
      });
    };
    const beat = () => 60000 / this.project.timing.bpm;
    $<HTMLSelectElement>("#sel-line-kind").onchange = (e) => {
      const kind = (e.target as HTMLSelectElement).value as DynamicsKind;
      line((d) => ({ ...d, kind, endT: kind === "cut" ? d.t : d.endT > d.t ? d.endT : Math.round(d.t + beat()) }));
    };
    $<HTMLSelectElement>("#sel-line-side").onchange = (e) => line((d) => ({ ...d, side: Number((e.target as HTMLSelectElement).value) as Side }));
    $<HTMLInputElement>("#sel-line-beats").onchange = (e) => line((d) => ({ ...d, endT: Math.round(d.t + Math.max(0.25, Number((e.target as HTMLInputElement).value) || 1) * beat()) }));
    $<HTMLSelectElement>("#sel-circle-who").onchange = (e) => {
      const t = this.element?.t, instrument = (e.target as HTMLSelectElement).value as CueInstrument;
      this.edit((p) => { const d = p.difficulties[this.diffIndex]!; d.cues = (d.cues ?? []).map((c) => (c.t === t ? { ...c, instrument } : c)); });
    };
    $<HTMLSelectElement>("#sel-side-to").onchange = (e) => {
      const t = this.element?.t, side = Number((e.target as HTMLSelectElement).value) as Side;
      this.edit((p) => { const d = p.difficulties[this.diffIndex]!; d.sides = (d.sides ?? []).map((x) => (x.t === t ? { ...x, side } : x)); });
    };
    $("#sel-earlier").onclick = () => this.nudge(-1);
    $("#sel-later").onclick = () => this.nudge(1);
    $("#sel-loop").onclick = () => this.loopSelection();
    $("#sel-goto").onclick = () => this.playFromSelection();
  }

  /** Moves the playback to the first selected event. */
  private playFromSelection(): void {
    const span = this.selectionSpan();
    if (!span) return;
    this.engine.seek(span.from);
    this.reveal(span.from);
  }

  styleSelection(style: NoteStyle): void {
    if (!this.selection.size) return toast("Select notes first (Shift+drag)", "warn");
    this.setNotes(styleNotes(this.notes, this.selection, style), new Set(this.selection));
  }

  // ------------------------------------------------------------ orchestra row (sides, long lines, circles)

  get sides(): SideChange[] {
    return this.project.difficulties[this.diffIndex]?.sides ?? [];
  }

  get dynamics(): Dynamics[] {
    return this.project.difficulties[this.diffIndex]?.dynamics ?? [];
  }

  /** From the snapped playhead on, this side plays (replaces a change at the same time). */
  setSideAtPlayhead(side: Side): void {
    const t = Math.min(snapMs(this.project.timing, this.engine.positionMs()), Math.floor(this.durationMs));
    const next = sortSides([...this.sides.filter((s) => s.t !== t), { t, side }]);
    this.edit((p) => (p.difficulties[this.diffIndex]!.sides = next));
    toast(`From ${fmt(t)} the ${SIDE_NAMES[side]} side plays`);
  }

  get cues(): Cue[] {
    return this.project.difficulties[this.diffIndex]?.cues ?? [];
  }

  private addLineFromPanel(kind: DynamicsKind): void {
    const on = $<HTMLSelectElement>("#orc-on").value;
    this.addDynamicsAtPlayhead(kind, kind === "cut" ? 0 : Number($<HTMLInputElement>("#orc-beats").value) || 1, on ? (Number(on) as Side) : undefined);
  }

  /** A long line (or release, louder, …) from the snapped playhead for a number of beats. */
  addDynamicsAtPlayhead(kind: DynamicsKind, beats: number, side?: Side): void {
    const t = snapMs(this.project.timing, this.engine.positionMs());
    this.addLine(kind, t, Math.round(t + Math.max(0, beats) * (60000 / this.project.timing.bpm)), side);
  }

  /** Without a side the line runs beside the notes; a release goes where the line before it was. */
  private addLine(kind: DynamicsKind, t: number, end: number, side?: Side): void {
    if (!this.durationMs) return toast("Import a song first", "error");
    if (t >= this.durationMs) return toast("That is past the end of the song", "warn");
    const endT = Math.min(Math.floor(this.durationMs), end);
    if (this.dynamics.some((d) => t < d.endT && Math.max(endT, t + 1) > d.t)) return toast("There is already a long line here — click it in the timeline to remove it", "warn");
    const before = kind === "cut" ? this.dynamics.filter((d) => d.endT <= t && t - d.endT < 60000 / this.project.timing.bpm).at(-1) : undefined;
    const d: Dynamics = { t, endT, kind, side: side ?? before?.side ?? lineSideFor(sideAt(this.sides, t)) };
    this.edit((p) => (p.difficulties[this.diffIndex]!.dynamics = sortDynamics([...this.dynamics, d])));
    toast(`${DYNAMICS_LOOK[kind].label} ${fmt(t)}–${fmt(endT)}, ${SIDE_NAMES[d.side!]}`);
  }

  /** A circle (cue) on the chosen musicians; one per time, so it replaces a circle already there. */
  addCue(ms: number, instrument = $<HTMLSelectElement>("#orc-cue").value as CueInstrument): void {
    if (!this.durationMs) return toast("Import a song first", "error");
    const t = snapMs(this.project.timing, ms);
    if (t >= this.durationMs) return toast("That is past the end of the song", "warn");
    this.edit((p) => (p.difficulties[this.diffIndex]!.cues = sortCues([...this.cues, { t, instrument }])));
    toast(`Circle at ${fmt(t)}: ${CUE_NAMES[instrument]}`);
  }

  /** The long line being drawn with the mouse, snapped to the grid and at least one beat long. */
  private draftLine(d: { from: number; to: number; kind: DynamicsKind }): Dynamics {
    const a = snapMs(this.project.timing, Math.min(d.from, d.to)), b = snapMs(this.project.timing, Math.max(d.from, d.to));
    return { t: a, endT: Math.max(b, Math.round(a + 60000 / this.project.timing.bpm)), kind: d.kind, side: lineSideFor(sideAt(this.sides, a)) };
  }

  /** Index of the long line or circle under the pointer, or -1. */
  private stripItemAt(part: "line" | "cue", ms: number): number {
    const px = 1 / this.view.pxPerMs;
    if (part === "line") return this.dynamics.findIndex((d) => ms >= d.t && ms <= Math.max(d.endT, d.t + 8 * px));
    return this.cues.findIndex((c) => Math.abs(c.t - ms) <= 9 * px);
  }

  private removeOrchestraItem(kind: "side" | "dyn" | "cue", index: number): void {
    this.edit((p) => {
      const d = p.difficulties[this.diffIndex]!;
      if (kind === "side") d.sides = (d.sides ?? []).filter((_, i) => i !== index);
      else if (kind === "cue") d.cues = (d.cues ?? []).filter((_, i) => i !== index);
      else d.dynamics = (d.dynamics ?? []).filter((_, i) => i !== index);
    });
  }

  private renderOrchestra(): void {
    const items: Array<{ t: number; row: HTMLElement }> = [];
    const add = (ref: EventRef, text: string, mark: string | null, color: string, remove: () => void) => {
      const row = eventRow(fmt(ref.t), text, () => this.goTo(ref));
      const sign = el("span", mark ? {} : { class: "dot" }, mark ?? "");
      if (mark) sign.style.color = color;
      else sign.style.background = color;
      row.insertBefore(sign, row.children[1]!);
      row.classList.toggle("selected", this.isSelected(refKey(ref)));
      const x = button("✕", remove, "quiet");
      x.title = "Remove";
      x.setAttribute("aria-label", `Remove ${text}`);
      x.onclick = (e) => { e.stopPropagation(); remove(); };
      row.append(x);
      items.push({ t: ref.t, row });
    };
    this.sides.forEach((s, i) => add({ kind: "side", t: s.t }, `${SIDE_NAMES[s.side]} side plays`, null, theme.accent, () => this.removeOrchestraItem("side", i)));
    this.dynamics.forEach((d, i) => add({ kind: "line", t: d.t, what: d.kind }, `${DYNAMICS_LOOK[d.kind].short}${d.endT > d.t ? ` until ${fmt(d.endT)}` : ""}${d.side ? `, ${SIDE_NAMES[d.side]}` : ""}`, null, DYNAMICS_LOOK[d.kind].color(), () => this.removeOrchestraItem("dyn", i)));
    this.cues.forEach((c, i) => add({ kind: "circle", t: c.t }, `Circle on ${CUE_NAMES[c.instrument]}`, "◎", theme.text, () => this.removeOrchestraItem("cue", i)));
    items.sort((a, b) => a.t - b.t);
    $("#orc-list").replaceChildren(...(items.length ? items.map((x) => x.row) : [el("li", { class: "muted" }, "Nothing yet: the whole song plays at the centre")]));
  }

  mirrorSelection(): void {
    if (!this.selection.size) return;
    const r = mirrorNotes(this.notes, this.selection);
    this.setNotes(r.notes, r.keys);
  }

  deleteSelection(): void {
    const e = this.element;
    if (e) {
      const i = e.kind === "line" ? this.dynamics.indexOf(this.selectedLine()!) : e.kind === "circle" ? this.cues.findIndex((c) => c.t === e.t) : this.sides.findIndex((x) => x.t === e.t);
      if (i >= 0) this.removeOrchestraItem(e.kind === "line" ? "dyn" : e.kind === "circle" ? "cue" : "side", i);
      return;
    }
    if (!this.selection.size) return;
    const n = this.selection.size;
    this.setNotes(deleteNotes(this.notes, this.selection), new Set());
    toast(`Deleted ${n} note${n === 1 ? "" : "s"}`);
  }

  copySelection(): void {
    if (!this.selection.size) return;
    this.clipboard = copyNotes(this.notes, this.selection);
    toast(`Copied ${this.clipboard.length} note${this.clipboard.length === 1 ? "" : "s"} — Ctrl+V pastes at the playhead`);
  }

  paste(): void {
    if (!this.clipboard.length) return toast("Nothing copied yet — select notes and press Ctrl+C", "warn");
    const at = snapMs(this.project.timing, this.engine.positionMs());
    const r = pasteNotes(this.notes, this.clipboard, at, this.durationMs);
    if (!r.keys.size) return toast("The copied notes would land past the end of the song", "warn");
    this.setNotes(r.notes, r.keys);
  }

  private lanesBetween(y0: number, y1: number): Set<number> {
    const [a, b] = y0 <= y1 ? [y0, y1] : [y1, y0];
    return new Set([0, 1, 2, 3].filter((l) => laneRowY(l) < b && laneRowY(l) + LAYOUT.laneH > a));
  }

  // ------------------------------------------------------------ tap tempo

  /** One tap (button or T). Taps while the song plays also give the grid offset. */
  tap(): void {
    const playing = this.engine.playing;
    const now = performance.now();
    if (now - this.lastTapAt > TAP_RESET_MS || playing !== this.tapsOnAudio) this.taps = [];
    this.lastTapAt = now;
    this.tapsOnAudio = playing;
    this.taps.push(playing ? this.engine.positionMs() : now);
    const r = tapTempo(this.taps, playing);
    const btn = $<HTMLButtonElement>("#btn-tap");
    btn.classList.add("active");
    btn.textContent = r ? `Tap · ${r.bpm}` : `Tap ${this.taps.length}/4`;
    window.clearTimeout(this.tapTimer);
    this.tapTimer = window.setTimeout(() => {
      btn.classList.remove("active");
      btn.textContent = "Tap";
      const done = tapTempo(this.taps, this.tapsOnAudio);
      if (done) this.commitTempo(done);
      else if (this.taps.length) toast("Tap at least 4 times in the rhythm of the song", "warn");
      this.taps = [];
    }, TAP_RESET_MS + 200); // wait as long as a tap may still arrive (slow tempos have up to 2 s between beats)
  }

  /** Applies a tapped tempo (and offset) as one undoable edit. */
  commitTempo(t: { bpm: number; offsetMs?: number }): void {
    this.edit((p) => {
      p.timing.bpm = t.bpm;
      if (t.offsetMs !== undefined) p.timing.offsetMs = t.offsetMs;
    });
    toast(`Tempo set to ${t.bpm} BPM${t.offsetMs !== undefined ? `, grid offset ${t.offsetMs} ms` : ""}`);
  }

  // ------------------------------------------------------------ performers

  get ensemble(): EnsembleId {
    return this.ensembles[this.project.meta.id] ?? DEFAULT_ENSEMBLE;
  }

  async loadEnsembles(): Promise<void> {
    const r = await window.mcs.gameEnsembles();
    if (r.ok) this.ensembles = r.value;
    this.renderStageBar();
  }

  setEnsemble(e: EnsembleId): void {
    const id = this.project.meta.id;
    this.ensembles = { ...this.ensembles, [id]: e };
    this.renderStageBar();
    void window.mcs.gameSetEnsemble(id, e).then((r) => { if (!r.ok) toast("The performers are kept only until the app closes: give the song an ID first", "warn"); });
  }

  private renderStageBar(): void {
    $("#stage-performers").replaceChildren(performerPicker(this.ensemble, (e) => this.setEnsemble(e)));
  }

  readonly overview = $<HTMLCanvasElement>("#overview");

  /** The strip over the timeline moves the view (not the playback). */
  private bindOverview(): void {
    const c = this.overview;
    const go = (e: PointerEvent) => { if (this.durationMs) this.scrollTo((e.offsetX / c.clientWidth) * this.durationMs - this.spanMs / 2); };
    c.onpointerdown = (e) => { c.setPointerCapture(e.pointerId); go(e); };
    c.onpointermove = (e) => { if (e.buttons & 1) go(e); };
  }

  private bindCanvas(): void {
    const c = this.canvas;
    c.addEventListener("contextmenu", (e) => e.preventDefault());
    c.addEventListener("mousemove", (e) => {
      if (this.press && Math.abs(e.offsetX - this.press.x) > 4) {
        // a drag that started on an unselected note moves that note
        const n = this.press.note, startMs = xToMs(this.view, this.press.x);
        this.press = null;
        this.select({ kind: "note", t: n.t, lane: n.lane });
        this.drag = { startMs, deltaMs: 0 };
      }
      if (this.box) { this.box.x1 = e.offsetX; this.box.y1 = e.offsetY; return; }
      if (this.lineDraft) { this.lineDraft.to = xToMs(this.view, e.offsetX); return; }
      if (this.drag) {
        const step = 60000 / this.project.timing.bpm / this.project.timing.snap, first = this.notes.find((n) => this.selection.has(noteKey(n)));
        this.drag.deltaMs = first ? this.gridDelta(first.t, Math.round((xToMs(this.view, e.offsetX) - this.drag.startMs) / step)) : 0;
        c.style.cursor = "grabbing";
        return;
      }
      const lane = laneAt(e.offsetY);
      if (this.focusMode && this.peaks) {
        const on = this.eventAt(e.offsetX, e.offsetY);
        this.hover = undefined;
        c.style.cursor = on ? "pointer" : "default";
        c.title = on ? "Click to select" : "Click to move the playback here · leave Focus (F) to edit notes on the timeline";
        return;
      }
      if (lane === undefined || !this.peaks || inGutter(e.offsetX)) {
        this.hover = undefined;
        c.style.cursor = this.peaks ? (inGutter(e.offsetX) ? "default" : "pointer") : "pointer";
        const part = this.peaks ? stripPart(e.offsetY) : undefined;
        const on = part === "line" || part === "cue" ? this.stripItemAt(part, xToMs(this.view, e.offsetX)) >= 0 : false;
        c.title = part === "line" ? (on ? "Click to remove this long line · Ctrl+click to select it" : "Drag to draw a long yellow line · Shift+drag: long blue line") : part === "cue" ? (on ? "Click to remove this circle · Ctrl+click to select it" : "Click to add a circle (cue)") : lane === undefined && this.peaks ? "Click to move the playback here" : "";
        return;
      }
      const ms = xToMs(this.view, e.offsetX);
      const hit = this.noteAt(ms, lane);
      const selected = !!hit && this.selection.has(noteKey(hit));
      this.hover = selected ? undefined : hit ? { lane, ms: hit.t, remove: true } : { lane, ms: snapMs(this.project.timing, ms), remove: false };
      c.style.cursor = selected ? "grab" : "pointer";
      c.title = selected ? "Drag to move the selected notes" : hit ? "Click to remove this note · drag to move it · Ctrl+click to select it" : `Click to add a ${LANES[lane]!.name} note · Shift+drag to select`;
    });
    c.addEventListener("mouseleave", () => (this.hover = undefined));
    c.addEventListener("mousedown", (e) => {
      // no song yet: the timeline itself is the import button
      if (!this.peaks) return void $("#btn-audio").click();
      if (inGutter(e.offsetX)) return;
      const lane = laneAt(e.offsetY);
      const ms = xToMs(this.view, e.offsetX);
      const part = stripPart(e.offsetY);
      if (this.focusMode || e.ctrlKey) {
        // Ctrl+click selects one event; on the strip under the large preview every click does
        const ref = this.eventAt(e.offsetX, e.offsetY);
        if (ref) return this.select(ref, e.ctrlKey && ref.kind === "note");
        if (this.focusMode) this.engine.seek(Math.max(0, ms));
        return;
      }
      if (part === "line" || part === "cue") {
        const i = this.stripItemAt(part, ms);
        if (i >= 0) return this.removeOrchestraItem(part === "line" ? "dyn" : "cue", i);
        if (e.button !== 0) return;
        if (part === "cue") return this.addCue(Math.max(0, ms));
        this.lineDraft = { from: Math.max(0, ms), to: Math.max(0, ms), kind: e.shiftKey ? "contain" : "sustain" };
        return;
      }
      if (lane === undefined) {
        this.engine.seek(Math.max(0, ms));
        return;
      }
      if (e.button === 2) return this.removeNote(ms, lane);
      if (e.button !== 0) return;
      // Shift+drag draws a selection box
      if (e.shiftKey) { this.box = { x0: e.offsetX, y0: e.offsetY, x1: e.offsetX, y1: e.offsetY }; return; }
      const hit = this.noteAt(ms, lane);
      // pressing on a selected note starts moving the whole selection
      if (hit && this.selection.has(noteKey(hit))) { this.drag = { startMs: ms, deltaMs: 0 }; return; }
      if (this.selection.size || this.element) this.clearSelection();
      // click toggles: on a note it removes it (on release, so that a drag can move it), on an empty spot it adds one (Alt = hold)
      if (hit) this.press = { x: e.offsetX, note: hit };
      else this.placeNote(ms, lane, e.altKey);
      this.hover = undefined;
    });
    window.addEventListener("mouseup", () => {
      if (this.press) {
        const n = this.press.note;
        this.press = null;
        this.removeNote(n.t, n.lane);
      }
      if (this.lineDraft) {
        const d = this.draftLine(this.lineDraft);
        this.lineDraft = null;
        this.addLine(d.kind, d.t, d.endT, d.side);
      }
      if (this.box) {
        const b = this.box;
        this.box = null;
        this.element = null;
        const keys = notesInBox(this.notes, xToMs(this.view, Math.min(b.x0, b.x1)), xToMs(this.view, Math.max(b.x0, b.x1)), this.lanesBetween(b.y0, b.y1));
        this.selection.clear();
        for (const k of keys) this.selection.add(k);
        this.syncForm();
      }
      if (this.drag) {
        const d = this.drag;
        this.drag = null;
        this.moveNotes(d.deltaMs);
      }
    });
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        if (e.ctrlKey) this.zoom(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.offsetX);
        else this.scrollTo(this.view.startMs + (e.deltaY + e.deltaX) / this.view.pxPerMs / 2);
      },
      { passive: false },
    );
  }

  private bindKeys(): void {
    window.addEventListener("keydown", (e) => {
      if (typing(e) || document.querySelector("dialog[open]") || !$("#tab-editor").classList.contains("active")) return;
      const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
      const keyOf = (k: string) => (k.length === 1 ? k.toLowerCase() : k);
      const arrowLane = Object.entries(LANES).find(([, l]) => l.key === keyOf(e.key));
      if (this.panel.open && this.panel.conducting && arrowLane && plain) {
        e.preventDefault();
        return this.panel.hit(Number(arrowLane[0]), this.engine.positionMs());
      }
      if (e.key === "Escape") {
        // one thing at a time, the most recent first
        if (this.selection.size || this.element) this.clearSelection();
        else if (this.panel.conducting) this.panel.setConducting(false);
        else if (this.focusMode) this.setFocus(false);
        return;
      }
      if (e.key === "?") return $<HTMLDialogElement>("#keys").showModal();
      if (plain) switch (e.key.toLowerCase()) {
        case "[": return this.setLoopPoint("a");
        case "]": return this.setLoopPoint("b");
        case "l": return e.shiftKey ? this.loopSelection() : this.toggleLoop();
        case "f": return this.setFocus(!this.focusMode);
        case "j": return this.playFromSelection();
        case "k":
          if (!this.panel.open) this.showPanel("preview");
          return this.panel.setConducting(!this.panel.conducting);
        case ",": return this.nudge(-1);
        case ".": return this.nudge(1);
      }
      if (e.ctrlKey && e.key.toLowerCase() === "a") { e.preventDefault(); return this.selectAll(); }
      if (e.ctrlKey && e.key.toLowerCase() === "c") { e.preventDefault(); return this.copySelection(); }
      if (e.ctrlKey && e.key.toLowerCase() === "x") { e.preventDefault(); this.copySelection(); return this.deleteSelection(); }
      if (e.ctrlKey && e.key.toLowerCase() === "v") { e.preventDefault(); return this.paste(); }
      if ((e.key === "Delete" || e.key === "Backspace") && (this.selection.size || this.element)) { e.preventDefault(); return this.deleteSelection(); }
      if (!e.ctrlKey && !e.altKey && e.key.toLowerCase() === "t") return this.tap();
      if (!e.ctrlKey && !e.altKey && e.key.toLowerCase() === "p") return this.togglePreview();
      if (plain) {
        const k = e.key.toLowerCase();
        if (k === "h") return this.addLineFromPanel("sustain");
        if (k === "b") return this.addLineFromPanel("contain");
        if (k === "c") return this.addCue(this.engine.positionMs());
      }
      // how the selected notes are conducted
      const style = { "2": "accent2", "3": "accent3", n: "normal" }[e.key.toLowerCase()] as NoteStyle | undefined;
      if (style && !e.ctrlKey && !e.altKey && this.selection.size) return this.styleSelection(style);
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
      } else if (!e.ctrlKey && !e.altKey && arrowLane) {
        // tap along: arrow keys add a note at the playhead (works while playing)
        e.preventDefault();
        if (!this.peaks) return toast("Import a song first", "warn");
        const lane = Number(arrowLane[0]);
        this.placeNote(this.engine.positionMs(), lane, false);
      } else if (e.key === "m") {
        const c = $<HTMLInputElement>("#chk-metronome");
        c.checked = !c.checked;
        this.engine.metronome = c.checked;
      }
    });
  }
}

/** True while a key belongs to the field that has the focus: text and numbers always, lists and sliders for their own keys. */
function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement;
  if (!t.tagName) return false; // the window itself
  if (t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable) return true;
  if (t.tagName === "SUMMARY") return e.code === "Space" || e.key === "Enter";
  if (t.tagName !== "INPUT") return false;
  const type = (t as HTMLInputElement).type;
  if (type === "range") return /^(Arrow|Home|End|Page)/.test(e.key);
  return type === "checkbox" ? e.code === "Space" : true;
}

/** A line of a list of events: its time, what it is, and a click (or Enter) that goes there. */
function eventRow(at: string, text: string, go?: () => void): HTMLElement {
  const li = el("li", go ? { tabindex: "0", title: "Click to go there" } : {}, el("span", { class: "at" }, at), el("span", {}, text));
  if (go) {
    li.onclick = go;
    li.onkeydown = (e) => { if (e.key === "Enter") { e.stopPropagation(); go(); } };
  }
  return li;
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
