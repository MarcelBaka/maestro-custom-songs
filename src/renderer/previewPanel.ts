import type { EnsembleId } from "../core/ensemble";
import { PlayAlong } from "../core/play-along";
import { barBeat, beatsBetween, clampLead, groupBeats, HitMap, LAYERS, parseLayers, refKey, type Beat, type EventRef, type LayerState } from "../core/preview-model";
import type { Loop } from "../core/transport";
import type { Cue, Dynamics, Note, SideChange, Timing } from "../core/types";
import { drawFalling, type Flash, type PreviewScene } from "./preview";
import { drawStage } from "./stage";
import { $ } from "./ui";
import { LANES, theme } from "./waveform";

/** What the panel reads from the editor every frame: the same map, position and selection the timeline shows. */
export interface PreviewSource {
  notes: Note[];
  sides: SideChange[];
  dynamics: Dynamics[];
  cues: Cue[];
  timing: Timing;
  positionMs: number;
  playing: boolean;
  /** Changes when the position jumps (seek, loop). */
  epoch: string;
  /** The loop, while the music keeps to it. */
  loop: Loop | null;
  hasAudio: boolean;
  /** The project names an audio file that could not be loaded. */
  audioMissing: boolean;
  difficulty: string;
  title: string;
  artist: string;
  ensemble: EnsembleId;
  selected: (key: string) => boolean;
  /** Changes with the selection. */
  selectionId: string;
}

const VIEW_KEY = "mcs-preview-view", LEAD_KEY = "mcs-preview-lead", LAYER_KEY = "mcs-preview-layers";

/** The game preview beside the timeline. It has no clock of its own and never changes the map. */
export class PreviewPanel {
  readonly canvas = $<HTMLCanvasElement>("#preview");
  open = false;
  view: "stage" | "lanes" = localStorage.getItem(VIEW_KEY) === "lanes" ? "lanes" : "stage";
  leadMs = clampLead(localStorage.getItem(LEAD_KEY));
  layers: LayerState = parseLayers(localStorage.getItem(LAYER_KEY));
  /** The arrow keys conduct (and are judged) instead of adding notes. */
  conducting = false;
  play: PlayAlong | null = null;
  /** Frames drawn since the start: stands still while the panel is closed (used by the smoke test). */
  frames = 0;
  readonly hits = new HitMap();
  private hover: string | undefined;
  private flashes: Flash[] = [];
  private beatsOf: Note[] | null = null;
  private beats: Beat[] = [];
  private holds = false;
  private epoch = "";
  private index = new Map<Note, number>();
  private drawn: unknown[] = [];
  private readonly text = new Map<string, string>();

  /** `pick`: an event was clicked; `go`: it was double-clicked (move the playback there). */
  constructor(private readonly pick: (ref: EventRef | undefined, add: boolean) => void, private readonly go: (ref: EventRef) => void) {}

  init(): void {
    const view = $<HTMLSelectElement>("#preview-view"), lead = $<HTMLInputElement>("#preview-lead");
    view.value = this.view;
    view.onchange = () => {
      this.view = view.value === "lanes" ? "lanes" : "stage";
      localStorage.setItem(VIEW_KEY, this.view);
    };
    const showLead = () => ($("#preview-lead-v").textContent = `${(this.leadMs / 1000).toFixed(1)} s`);
    lead.value = String(this.leadMs);
    lead.oninput = () => {
      this.leadMs = clampLead(lead.value);
      localStorage.setItem(LEAD_KEY, String(this.leadMs));
      showLead();
    };
    showLead();
    for (const l of LAYERS) {
      const box = $<HTMLInputElement>(`#layer-${l}`);
      box.checked = this.layers[l];
      box.onchange = () => {
        this.layers = { ...this.layers, [l]: box.checked };
        localStorage.setItem(LAYER_KEY, JSON.stringify(this.layers));
      };
    }
    $("#btn-conduct").onclick = () => this.setConducting(!this.conducting);
    const c = this.canvas, at = (e: MouseEvent) => this.hits.pick(e.offsetX, e.offsetY);
    c.onmousemove = (e) => {
      const ref = at(e);
      this.hover = ref && refKey(ref);
      c.style.cursor = ref ? "pointer" : "default";
      c.title = ref ? "Click to select it on the timeline · double-click to move the playback there" : "";
    };
    c.onmouseleave = () => (this.hover = undefined);
    c.onmousedown = (e) => { if (e.button === 0) this.pick(at(e), e.ctrlKey || e.shiftKey); };
    c.ondblclick = (e) => { const ref = at(e); if (ref) this.go(ref); };
  }

  setConducting(on: boolean): void {
    this.conducting = on;
    this.play = null;
    this.flashes = [];
    const b = $("#btn-conduct");
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  }

  /** An arrow key while conducting: judged against the gestures reaching the hit line. */
  hit(lane: number, positionMs: number): void {
    if (!this.play) return;
    const r = this.play.hit(positionMs, lane);
    const look = { perfect: ["Perfect", theme.ok], good: ["Good", theme.warn], miss: ["Miss", theme.bad], wrong: ["✕", theme.muted] }[r.judgement];
    this.flashes.push({ lane, text: look[0]!, color: look[1]!, at: performance.now() });
  }

  /** Result of conducting, for a message; empty when no key was pressed. */
  summary(): string {
    const p = this.play;
    if (!p || p.counts.perfect + p.counts.good + p.wrong === 0) return "";
    return `${p.counts.perfect} perfect, ${p.counts.good} good, ${p.counts.miss} missed — accuracy ${Math.round(p.accuracy * 100)}%, best combo ${p.maxCombo}`;
  }

  render(s: PreviewSource): void {
    if (!this.open) return;
    const now = performance.now();
    const edited = this.beatsOf !== s.notes;
    if (edited) {
      this.beatsOf = s.notes;
      this.beats = groupBeats(s.notes);
      this.holds = s.notes.some((n) => n.type === "hold");
    }
    if (this.conducting) {
      // a jump, a loop or an edit starts the score again: old results would belong to other notes
      if (!this.play || edited || s.epoch !== this.epoch) {
        this.play = new PlayAlong(this.beats.flatMap((b) => b.notes), s.positionMs);
        this.index = new Map(this.play.notes.map((n, i) => [n, i]));
      }
      for (const i of this.play.update(s.positionMs)) this.flashes.push({ lane: this.play.notes[i]!.lane, text: "Miss", color: theme.bad, at: now });
    }
    this.epoch = s.epoch;
    this.flashes = this.flashes.filter((f) => now - f.at < 500);
    this.status(s);

    // nothing moved and nothing changed: keep the picture
    const c = this.canvas;
    const state = [s.notes, s.sides, s.dynamics, s.cues, s.timing, s.positionMs, s.playing, s.ensemble, s.title, s.artist, s.selectionId, s.loop?.toMs, s.loop?.fromMs, this.view, this.leadMs, this.layers, this.hover, this.conducting, c.clientWidth, c.clientHeight, window.devicePixelRatio, theme];
    if (!this.flashes.length && state.every((v, i) => v === this.drawn[i])) return;
    this.drawn = this.flashes.length ? [] : state;
    this.frames++;
    this.hits.clear();
    const play = this.play;
    const scene: PreviewScene = {
      beats: this.beats, sides: s.sides, dynamics: s.dynamics, cues: s.cues, timing: s.timing, positionMs: s.positionMs, playing: s.playing, leadMs: this.leadMs, layers: this.layers, ensemble: s.ensemble, title: s.title, artist: s.artist,
      ...(this.conducting && play ? { judged: (n: Note) => play.judged.get(this.index.get(n) ?? -1), counts: play.counts } : {}),
      ...(s.loop ? { loop: s.loop } : {}),
      flashes: this.flashes, now, selected: s.selected, hover: this.hover, hits: this.hits,
    };
    if (this.view === "stage") drawStage(c, scene);
    else drawFalling(c, scene);
  }

  /** The line above the picture: where the music is, and what comes next. */
  private status(s: PreviewSource): void {
    const at = barBeat(s.timing, s.positionMs);
    this.set("#pv-diff", s.difficulty);
    this.set("#pv-bar", !s.hasAudio ? "" : at ? `Bar ${at.bar}` : "Before bar 1");
    const pips = $("#pv-pips");
    if (pips.hidden === s.hasAudio) pips.hidden = !s.hasAudio;
    if (pips.dataset.beat !== String(at?.beat ?? 0)) {
      pips.dataset.beat = String(at?.beat ?? 0);
      [...pips.children].forEach((p, i) => p.classList.toggle("on", i + 1 === at?.beat));
    }
    // in a loop the next gesture after B is the first one after A
    let next = beatsBetween(this.beats, s.positionMs + 1, s.positionMs + 60_000)[0], wait = next ? next.t - s.positionMs : 0;
    if (s.loop && (!next || next.t >= s.loop.toMs)) {
      next = beatsBetween(this.beats, s.loop.fromMs, s.loop.toMs - 1)[0];
      wait = next ? s.loop.toMs - s.positionMs + next.t - s.loop.fromMs : 0;
    }
    const arrows = next && [...new Set(next.notes.map((n) => `${LANES[n.lane]!.arrow}${n.accent ? `×${n.accent}` : ""}`))].join(" ");
    this.set("#pv-next", next ? `Next ${arrows} in ${(wait / 1000).toFixed(1)} s` : this.beats.length ? "No more gestures" : "");
    const p = this.conducting ? this.play : null;
    this.set("#pv-score", p ? `${p.counts.perfect + p.counts.good} hit · ${p.counts.miss} missed · combo ${p.combo} · ${Math.round(p.accuracy * 100)}%` : "");
    this.set("#pv-message", !s.hasAudio
      ? s.audioMissing ? "The project's audio file was not found. Use Import Audio to add it again." : "Import a song to see its map here."
      : !this.beats.length ? `${s.difficulty} has no gestures yet. Click the lanes to add some, or use Auto-map.`
      : this.holds ? "This map has hold notes. Maestro has no such gesture, so they are marked and will not be in the game." : "");
  }

  private set(id: string, text: string): void {
    if (this.text.get(id) === text) return;
    this.text.set(id, text);
    const e = $(id);
    e.textContent = text;
    e.hidden = !text;
  }
}
