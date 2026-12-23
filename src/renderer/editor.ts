import { analyzeOnsets, autoElements, autoMap, estimateTempo, mixToMono, type Density } from "../core/automap";
import { addNote, copyNotes, deleteNotes, dropLowNotes, mirrorNotes, noteKey, notesInBox, pasteNotes, removeNoteNear, shiftNotes, styleNotes, type NoteStyle } from "../core/editing";
import { sortCues, sortDynamics, sortSides } from "../core/beatmap-io";
import { blocksGame, maestroIssues, type PlayIssue, type PlayIssueKind } from "../core/maestro-check";
import { elementIssues, lineSideFor, sideAt, type ElementIssue } from "../core/orchestra";
import { PlayAlong } from "../core/play-along";
import { DEFAULT_SOUND, formatSound, sanitizeSound, type SoundSettings } from "../core/sound-settings";
import { TAP_RESET_MS, tapTempo } from "../core/tap-tempo";
import type { ValidationIssue } from "../core/errors";
import { newProject, snapLengthMs, snapMs, sortNotes, type ProjectFile } from "../core/project";
import { ALLOWED_SNAPS, CUE_INSTRUMENTS, CUE_NAMES, SIDE_NAMES, type Cue, type CueInstrument, type Dynamics, type DynamicsKind, type Note, type Side, type SideChange, type Timing } from "../core/types";
import type { AudioFilePayload, DroppedResult, OpenedProject, Result } from "../shared/api";
import { AudioEngine } from "./audioEngine";
import { History } from "./history";
import { $, button, el, toast } from "./ui";
import { DEFAULT_ENSEMBLE, type EnsembleId } from "../core/ensemble";
import { performerPicker } from "./performers";
import { drawPreview, type Flash } from "./preview";
import { drawStage, watching } from "./stage";
import { computePeaks, draw, DYNAMICS_LOOK, inGutter, laneAt, laneRowY, LANES, LAYOUT, msToX, stripPart, theme, xToMs, type View } from "./waveform";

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
  readonly history = new History<ProjectFile>();
  readonly engine = new AudioEngine(() => this.project.timing, () => this.notes);
  private hover?: { ms: number; lane: number; remove: boolean };
  /** guided steps: the tempo counts as set once the user touched it (or opened a project) */
  private tempoSet = false;
  private exported = false;
  private issues: ValidationIssue[] = [];
  private validateTimer: number | undefined;
  readonly canvas = $<HTMLCanvasElement>("#timeline");
  /** Selected notes of the current difficulty (noteKey). */
  readonly selection = new Set<string>();
  private clipboard: Note[] = [];
  private drag: { startMs: number; deltaMs: number } | null = null;
  private box: { x0: number; y0: number; x1: number; y1: number } | null = null;
  private checks: { notes: Note[]; issues: PlayIssue[]; flags: Map<string, PlayIssueKind> } | null = null;
  /** Game-style preview instead of the timeline. */
  previewMode = false;
  /** The preview shows the stage from the conductor's desk, or the notes in columns. */
  previewView: "stage" | "lanes" = localStorage.getItem("mcs-preview-view") === "lanes" ? "lanes" : "stage";
  /** Performers by song id, as saved by the app. */
  private ensembles: Record<string, EnsembleId> = {};
  play: PlayAlong | null = null;
  private flashes: Flash[] = [];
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
    this.bindKeys();
    this.engine.onEnded = () => {
      this.refreshButtons();
      if (this.previewMode) this.previewSummary();
    };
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
    this.audioPath = a.path || null; // no path: audio held only in memory (a game song), never exported
    const durationMs = Math.floor(buf.duration * 1000);
    const set = (p: ProjectFile) => {
      p.audio = { path: a.path || p.audio?.path || "audio", durationMs, sha256: p.audio?.sha256 ?? "" };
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
      void window.mcs.clearAutosave();
      this.tempoSet = false;
      this.exported = false;
      this.selection.clear();
      if (this.previewMode) this.togglePreview();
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
      if (this.previewMode) this.startPlayAlong();
      this.refreshButtons();
    };
    $("#btn-undo").onclick = () => this.undo();
    $("#btn-redo").onclick = () => this.redo();
    $<HTMLInputElement>("#chk-metronome").onchange = (e) => (this.engine.metronome = (e.target as HTMLInputElement).checked);
    $<HTMLInputElement>("#chk-hitsound").onchange = (e) => (this.engine.hitsounds = (e.target as HTMLInputElement).checked);
    $("#btn-automap").onclick = () => void this.runAutoMap();
    $("#btn-tap").onclick = () => this.tap();
    $("#btn-preview").onclick = () => this.togglePreview();
    $<HTMLSelectElement>("#preview-view").onchange = (e) => {
      this.previewView = (e.target as HTMLSelectElement).value === "lanes" ? "lanes" : "stage";
      localStorage.setItem("mcs-preview-view", this.previewView);
    };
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
    $("#sel-clear").onclick = () => { this.selection.clear(); this.syncForm(); };
    $("#btn-cover").onclick = async () => {
      const r = await window.mcs.openCover();
      if (!r.ok) return toast(r.error, "error");
      if (!r.value) return;
      this.coverThumbs.set(r.value.path, r.value.dataUrl);
      this.edit((p) => (p.cover = { path: r.value!.path }));
      toast("Cover set — it is packed into the exported ZIP and shown in the game");
    };
    $("#btn-cover-remove").onclick = () => this.edit((p) => (p.cover = null));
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
      this.selection.clear();
      if (this.previewMode) this.startPlayAlong(); // the preview follows the selected difficulty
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
    if (expert >= 0) {
      this.diffIndex = expert;
      this.syncForm();
      this.scheduleValidation();
    }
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
    this.engine.stop();
    const lowNotes = dropLowNotes(o.project.difficulties);
    this.project = o.project;
    this.projectPath = o.path;
    this.diffIndex = 0;
    this.tempoSet = true;
    this.exported = false;
    this.history.clear();
    this.peaks = null;
    this.audioPath = null;
    this.engine.buffer = null;
    this.selection.clear();
    if (this.previewMode) this.togglePreview();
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
      if (detect) Object.assign(timing, estimateTempo(analysis));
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
      if (detect) this.tempoSet = true;
      this.selection.clear();
      ($("#automap") as HTMLDetailsElement).open = false;
      const total = generated.reduce((n, g) => n + g.notes.length, 0);
      const what = generated.length > 1 ? generated.map((g) => `${g.name} ${g.notes.length}`).join(", ") + " notes" : `${total} notes`;
      const sum = (k: "dynamics" | "cues") => generated.reduce((n, g) => n + (g.extra?.[k].length ?? 0), 0);
      const extras = elements ? `, ${sum("dynamics")} long lines, ${sum("cues")} circles` : "";
      toast(total ? `Placed ${what}${extras}${detect ? ` at ${timing.bpm} BPM (offset ${timing.offsetMs} ms)` : ""} — listen through and adjust` : "No clear note onsets were found in this audio", total ? "info" : "warn");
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
    this.renderOrchestra();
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
    // the selection follows the notes; drop keys whose notes are gone (undo, delete, other difficulty)
    const present = new Set(this.notes.map(noteKey));
    for (const k of [...this.selection]) if (!present.has(k)) this.selection.delete(k);
    $("#selection-bar").hidden = this.selection.size === 0;
    $("#selection-count").textContent = `${this.selection.size} selected`;
    this.renderMaestroChecks();
    const thumb = p.cover ? this.coverThumbs.get(p.cover.path) : undefined;
    const img = $<HTMLImageElement>("#cover-img");
    img.hidden = !thumb;
    if (thumb && img.src !== thumb) img.src = thumb;
    $("#cover-none").hidden = !!p.cover;
    $("#cover-none").textContent = "No cover — the game gets a generated one";
    $("#btn-cover-remove").hidden = !p.cover;
    if (p.cover && !thumb) { $("#cover-none").hidden = false; $("#cover-none").textContent = p.cover.path; }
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
    if (this.previewMode) {
      const pos = this.engine.positionMs();
      const missed = this.play?.update(pos) ?? [];
      if (!watching(this.play)) for (const i of missed) this.flashes.push({ lane: this.play!.notes[i]!.lane, text: "Miss", color: theme.bad, at: performance.now() });
      this.flashes = this.flashes.filter((f) => performance.now() - f.at < 500);
      if (this.previewView === "stage") {
        const p = this.project;
        drawStage(this.canvas, { notes: this.play?.notes ?? sortNotes(this.notes), sides: this.sides, dynamics: this.dynamics, cues: this.cues, positionMs: pos, playing: this.engine.playing, bpm: p.timing.bpm, offsetMs: p.timing.offsetMs, play: this.play, flashes: this.flashes, now: performance.now(), title: p.meta.title, artist: p.meta.artist, ensemble: this.ensemble });
        return;
      }
      drawPreview(this.canvas, { notes: this.play?.notes ?? sortNotes(this.notes), positionMs: pos, play: this.play, flashes: this.flashes, now: performance.now(), dynamics: this.dynamics, cues: this.cues });
      return;
    }
    draw(this.canvas, {
      sides: this.sides,
      dynamics: this.dynamics,
      cues: this.cues,
      lineDraft: this.lineDraft ? this.draftLine(this.lineDraft) : undefined,
      view: this.view,
      peaks: this.peaks,
      durationMs: this.durationMs,
      timing: this.project.timing,
      notes: this.notes,
      positionMs: this.engine.positionMs(),
      hover: this.drag || this.box ? undefined : this.hover,
      selected: this.selection,
      flagged: this.maestroChecks().flags,
      box: this.box ?? undefined,
      dragDeltaMs: this.drag?.deltaMs,
    });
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
    const seen = new Set<string>();
    const rows = issues.filter((i) => { const k = `${i.kind}:${i.t}`; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 30);
    const extraRows = extra.slice(0, 20).map((i) => {
      const li = el("li", { class: "dense", title: "Click to jump there" }, `Maestro · ${fmt(i.t)} · ${i.message}`);
      li.onclick = () => { this.view.startMs = i.t - 1000; this.engine.seek(i.t); };
      return li;
    });
    $("#maestro-list").replaceChildren(...extraRows, ...rows.map((i) => {
      const li = el("li", { class: blocksGame(i) ? "" : "dense", title: "Click to jump there" }, `Maestro · ${fmt(i.t)} · ${LANES[i.lane]!.name}: ${i.message}`);
      li.onclick = () => { this.view.startMs = i.t - 1000; this.engine.seek(i.t); };
      return li;
    }));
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
    const jump = (t: number) => { this.view.startMs = t - 1000; this.engine.seek(t); };
    const items: HTMLElement[] = [];
    this.sides.forEach((s, i) => {
      const li = el("li", { title: "Click to jump there" }, el("span", { class: "dot" }), `${fmt(s.t)} · ${SIDE_NAMES[s.side]} side`);
      (li.firstChild as HTMLElement).style.background = theme.accent;
      li.onclick = () => jump(s.t);
      const x = button("✕", () => this.removeOrchestraItem("side", i), "secondary");
      x.onclick = (e) => { e.stopPropagation(); this.removeOrchestraItem("side", i); };
      li.append(x);
      items.push(li);
    });
    this.dynamics.forEach((d, i) => {
      const look = DYNAMICS_LOOK[d.kind];
      const li = el("li", { title: "Click to jump there" }, el("span", { class: "dot" }), `${fmt(d.t)}–${fmt(d.endT)} · ${look.label}${d.side ? ` · ${SIDE_NAMES[d.side]}` : ""}`);
      (li.firstChild as HTMLElement).style.background = look.color();
      li.onclick = () => jump(d.t);
      const x = button("✕", () => this.removeOrchestraItem("dyn", i), "secondary");
      x.onclick = (e) => { e.stopPropagation(); this.removeOrchestraItem("dyn", i); };
      li.append(x);
      items.push(li);
    });
    this.cues.forEach((c, i) => {
      const li = el("li", { title: "Click to jump there" }, el("span", {}, "◎"), `${fmt(c.t)} · circle · ${CUE_NAMES[c.instrument]}`);
      li.onclick = () => jump(c.t);
      const x = button("✕", () => this.removeOrchestraItem("cue", i), "secondary");
      x.onclick = (e) => { e.stopPropagation(); this.removeOrchestraItem("cue", i); };
      li.append(x);
      items.push(li);
    });
    if (!items.length) items.push(el("li", { class: "muted" }, "Nothing yet — the whole song plays at the centre"));
    $("#orc-list").replaceChildren(...items);
  }

  mirrorSelection(): void {
    if (!this.selection.size) return;
    const r = mirrorNotes(this.notes, this.selection);
    this.setNotes(r.notes, r.keys);
  }

  deleteSelection(): void {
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
    this.tempoSet = true;
    toast(`Tempo set to ${t.bpm} BPM${t.offsetMs !== undefined ? `, grid offset ${t.offsetMs} ms` : ""}`);
  }

  // ------------------------------------------------------------ game-style preview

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
    $("#stage-bar").hidden = !this.previewMode;
    $<HTMLSelectElement>("#preview-view").value = this.previewView;
    $("#stage-performers").replaceChildren(performerPicker(this.ensemble, (e) => this.setEnsemble(e)));
  }

  togglePreview(): void {
    if (!this.previewMode && !this.engine.buffer) return toast("Import a song first", "warn");
    this.previewMode = !this.previewMode;
    const btn = $("#btn-preview");
    btn.classList.toggle("active", this.previewMode);
    btn.textContent = this.previewMode ? "✕ Exit preview" : "🎮 Game preview";
    this.canvas.style.cursor = this.previewMode ? "default" : "pointer";
    this.renderStageBar();
    if (this.previewMode) void this.loadEnsembles();
    if (this.previewMode) {
      // after the song ended, play() rewinds to the start: score from there, not from the end
      if (!this.engine.playing && this.engine.positionMs() >= this.durationMs - 1) this.engine.seek(0);
      this.startPlayAlong();
      if (!this.engine.playing) void this.engine.play().then(() => this.refreshButtons());
    } else {
      if (this.engine.playing) this.engine.pause();
      this.previewSummary();
      this.play = null;
      this.refreshButtons();
    }
  }

  private startPlayAlong(): void {
    this.play = new PlayAlong(sortNotes(this.notes), this.engine.positionMs());
    this.flashes = [];
  }

  /** An arrow key in the preview: judged against the gestures reaching the hit line. */
  previewHit(lane: number): void {
    if (!this.play) return;
    const r = this.play.hit(this.engine.positionMs(), lane);
    const look = { perfect: ["Perfect", theme.ok], good: ["Good", theme.warn], miss: ["Miss", theme.bad], wrong: ["✕", theme.muted] }[r.judgement];
    this.flashes.push({ lane, text: look[0]!, color: look[1]!, at: performance.now() });
  }

  private previewSummary(): void {
    const p = this.play;
    if (!p || watching(p)) return; // only watched: there is nothing to score
    toast(`Preview: ${p.counts.perfect} perfect, ${p.counts.good} good, ${p.counts.miss} missed — accuracy ${Math.round(p.accuracy * 100)}%, best combo ${p.maxCombo}`);
  }

  private bindCanvas(): void {
    const c = this.canvas;
    c.addEventListener("contextmenu", (e) => e.preventDefault());
    c.addEventListener("mousemove", (e) => {
      if (this.previewMode) return;
      if (this.box) { this.box.x1 = e.offsetX; this.box.y1 = e.offsetY; return; }
      if (this.lineDraft) { this.lineDraft.to = xToMs(this.view, e.offsetX); return; }
      if (this.drag) {
        const step = 60000 / this.project.timing.bpm / this.project.timing.snap;
        this.drag.deltaMs = Math.round((xToMs(this.view, e.offsetX) - this.drag.startMs) / step) * step;
        return;
      }
      const lane = laneAt(e.offsetY);
      if (lane === undefined || !this.peaks || inGutter(e.offsetX)) {
        this.hover = undefined;
        c.style.cursor = this.peaks ? (inGutter(e.offsetX) ? "default" : "pointer") : "pointer";
        const part = this.peaks ? stripPart(e.offsetY) : undefined;
        const on = part === "line" || part === "cue" ? this.stripItemAt(part, xToMs(this.view, e.offsetX)) >= 0 : false;
        c.title = part === "line" ? (on ? "Click to remove this long line" : "Drag to draw a long yellow line · Shift+drag: long blue line") : part === "cue" ? (on ? "Click to remove this circle" : "Click to add a circle (cue)") : "";
        return;
      }
      const ms = xToMs(this.view, e.offsetX);
      const hit = this.noteAt(ms, lane);
      const selected = !!hit && this.selection.has(noteKey(hit));
      this.hover = selected ? undefined : hit ? { lane, ms: hit.t, remove: true } : { lane, ms: snapMs(this.project.timing, ms), remove: false };
      c.style.cursor = selected ? "grab" : "pointer";
      c.title = selected ? "Drag to move the selected notes" : hit ? "Click to remove this note" : `Click to add a ${LANES[lane]!.name} note · Shift+drag to select`;
    });
    c.addEventListener("mouseleave", () => (this.hover = undefined));
    c.addEventListener("mousedown", (e) => {
      if (this.previewMode) return;
      // no song yet: the timeline itself is the import button
      if (!this.peaks) return void $("#btn-audio").click();
      if (inGutter(e.offsetX)) return;
      const lane = laneAt(e.offsetY);
      const ms = xToMs(this.view, e.offsetX);
      const part = stripPart(e.offsetY);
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
      if (this.selection.size) { this.selection.clear(); this.syncForm(); }
      // click toggles: on a note it removes it, on an empty spot it adds one (Alt = hold)
      if (hit) this.removeNote(ms, lane);
      else this.placeNote(ms, lane, e.altKey);
      this.hover = undefined;
    });
    window.addEventListener("mouseup", () => {
      if (this.lineDraft) {
        const d = this.draftLine(this.lineDraft);
        this.lineDraft = null;
        this.addLine(d.kind, d.t, d.endT, d.side);
      }
      if (this.box) {
        const b = this.box;
        this.box = null;
        const keys = notesInBox(this.notes, xToMs(this.view, Math.min(b.x0, b.x1)), xToMs(this.view, Math.max(b.x0, b.x1)), this.lanesBetween(b.y0, b.y1));
        this.selection.clear();
        for (const k of keys) this.selection.add(k);
        this.syncForm();
      }
      if (this.drag) {
        const d = this.drag;
        this.drag = null;
        if (d.deltaMs) {
          const r = shiftNotes(this.notes, this.selection, d.deltaMs, this.durationMs);
          if (r) this.setNotes(r.notes, r.keys);
          else toast("Some selected notes would leave the song", "warn");
        }
      }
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
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "SELECT" || !$("#tab-editor").classList.contains("active")) return;
      const keyOf = (k: string) => (k.length === 1 ? k.toLowerCase() : k);
      const arrowLane = Object.entries(LANES).find(([, l]) => l.key === keyOf(e.key));
      if (this.previewMode && arrowLane && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        return this.previewHit(Number(arrowLane[0]));
      }
      if (e.key === "Escape") {
        if (this.previewMode) this.togglePreview();
        else if (this.selection.size) { this.selection.clear(); this.syncForm(); }
        return;
      }
      if (e.ctrlKey && e.key.toLowerCase() === "a") { e.preventDefault(); return this.selectAll(); }
      if (e.ctrlKey && e.key.toLowerCase() === "c") { e.preventDefault(); return this.copySelection(); }
      if (e.ctrlKey && e.key.toLowerCase() === "x") { e.preventDefault(); this.copySelection(); return this.deleteSelection(); }
      if (e.ctrlKey && e.key.toLowerCase() === "v") { e.preventDefault(); return this.paste(); }
      if ((e.key === "Delete" || e.key === "Backspace") && this.selection.size) { e.preventDefault(); return this.deleteSelection(); }
      if (!e.ctrlKey && !e.altKey && e.key.toLowerCase() === "t") return this.tap();
      if (!e.ctrlKey && !e.altKey && e.key.toLowerCase() === "p") return this.togglePreview();
      if (!e.ctrlKey && !e.altKey && !this.previewMode) {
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

export function fmt(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`;
}

/** "the song package is not valid" plus the first problems, so the user sees why it did not open. */
function openError(r: Extract<Result<unknown>, { ok: false }>): string {
  const issues = r.issues?.slice(0, 3).map((i) => `${i.path}: ${i.message}`) ?? [];
  return issues.length ? `${r.error} — ${issues.join("; ")}` : r.error;
}
