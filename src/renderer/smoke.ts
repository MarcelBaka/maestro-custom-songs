import { addNote } from "../core/editing";
import { refKey } from "../core/preview-model";
import { SongClock } from "../core/transport";
import { makeSineWav } from "../core/wav";
import { measureAudio } from "./audio-length";
import type { Editor } from "./editor";
import { LAYOUT } from "./waveform";

/**
 * Automated check of D2/D4 inside the real Electron renderer (npm run smoke):
 * decodes synthetic OGG/MP3/WAV with Web Audio, plays each one, draws the waveform,
 * schedules metronome + hitsound clicks and exercises undo.
 */
export async function runSmoke(editor: Editor, fixtures: Array<{ name: string; bytes: ArrayBuffer }>): Promise<void> {
  const report: { ok: boolean; formats: Record<string, unknown>; checks: Record<string, boolean>; errors: string[] } = { ok: false, formats: {}, checks: {}, errors: [] };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    editor.render();
    await window.mcs.smokeShot("editor-empty");
    // the empty project: one line in the header whatever the update corner says, no loop to remove, one thing to do
    const corner = document.querySelector<HTMLElement>("#update-text")!, said = corner.textContent, head = document.querySelector<HTMLElement>("header")!;
    corner.textContent = "can't check for updates: a very long message with a path in it ".repeat(6);
    const row = [...head.children].map((c) => c.getBoundingClientRect()), h1 = head.querySelector("h1")!.getBoundingClientRect();
    report.checks.headerFits = h1.height < 26 && row.every((b) => b.bottom <= head.getBoundingClientRect().bottom + 1 && b.right <= window.innerWidth + 1) && document.documentElement.scrollWidth <= window.innerWidth;
    corner.textContent = said;
    const off = (id: string) => document.querySelector<HTMLButtonElement>(id)!.disabled;
    report.checks.emptyProject = getComputedStyle(document.querySelector("#btn-loop-clear")!).visibility === "hidden" && off("#btn-play") && off("#btn-loop") && off("#btn-export-top") && !off("#btn-audio") && document.querySelector<HTMLElement>("#checks-badge")!.hidden;
    for (const f of fixtures) {
      try {
        await editor.loadAudio({ path: f.name, name: f.name, bytes: f.bytes });
        const before = editor.engine.positionMs();
        await editor.engine.play();
        await sleep(400);
        const advanced = editor.engine.positionMs() - before;
        editor.engine.pause();
        // the Mod Manager measures files without the editor: both must agree on the length of a song
        const measuredMs = await measureAudio(f.bytes.slice(0));
        report.formats[f.name] = {
          decoded: true,
          durationMs: Math.round(editor.engine.durationMs),
          measuredMs,
          playedMs: Math.round(advanced),
          contextState: editor.engine.ctx.state,
          ok: editor.engine.durationMs > 900 && advanced > 150 && Math.abs(measuredMs - editor.durationMs) <= 1,
        };
      } catch (e) {
        report.formats[f.name] = { decoded: false, error: String(e), ok: false };
      }
    }
    // waveform pixels
    editor.render();
    const g = editor.canvas.getContext("2d")!;
    const img = g.getImageData(0, 0, editor.canvas.width, Math.min(editor.canvas.height, 160));
    let colored = 0;
    for (let i = 0; i < img.data.length; i += 4) if (img.data[i + 2]! > 200 && img.data[i]! < 160) colored++;
    report.checks.waveformDrawn = colored > 100;

    // metronome + hitsound scheduling against the audio clock
    editor.project.difficulties[0]!.notes = addNote(addNote([], { t: 100, lane: 0, type: "tap" }), { t: 300, lane: 1, type: "tap" });
    editor.engine.metronome = true;
    editor.engine.hitsounds = true;
    editor.engine.seek(0);
    const clicksBefore = editor.engine.scheduledClicks;
    await editor.engine.play();
    await sleep(700);
    editor.engine.pause();
    report.checks.clicksScheduled = editor.engine.scheduledClicks - clicksBefore >= 3;

    // undo through the editor API
    const n0 = editor.notes.length;
    (editor as unknown as { edit: (f: (p: typeof editor.project) => void) => void }).edit((p) => (p.difficulties[0]!.notes = []));
    const cleared = editor.notes.length === 0;
    editor.undo();
    report.checks.undoWorks = cleared && editor.notes.length === n0;

    // a real mouse click on the Up lane adds a note there; a second click on it removes it
    const rect = editor.canvas.getBoundingClientRect();
    const clickAt = (x: number, y: number) => {
      for (const type of ["mousedown", "mouseup"]) editor.canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: rect.left + 1 + x, clientY: rect.top + 1 + y }));
    };
    const cx = LAYOUT.gutter + 120;
    const cy = LAYOUT.rulerH + LAYOUT.waveH + LAYOUT.stripH + LAYOUT.laneH / 2; // first row = Up (lane 3), below the orchestra row
    const before = editor.notes.length;
    clickAt(cx, cy);
    const added = editor.notes.length === before + 1 && editor.notes.some((n) => n.lane === 3);
    clickAt(cx, cy);
    report.checks.clickAddsAndRemovesNote = added && editor.notes.length === before;

    // leave a representative state on screen for the screenshot
    editor.project.difficulties[0]!.notes = [
      { t: 0, lane: 0, type: "tap" }, { t: 250, lane: 1, type: "tap" }, { t: 500, lane: 2, type: "hold", durationMs: 500 },
      { t: 750, lane: 3, type: "tap" }, { t: 1000, lane: 0, type: "tap" }, { t: 1250, lane: 1, type: "tap" },
    ];
    editor.engine.seek(620);
    editor.render();
    const formatsOk = ["synthetic.wav", "synthetic.ogg", "synthetic.mp3"].every((n) => (report.formats[n] as { ok?: boolean } | undefined)?.ok);
    report.ok = formatsOk && Object.values(report.checks).every(Boolean);
  } catch (e) {
    report.errors.push(String((e as Error).stack ?? e));
  }
  // sound settings: bass starts reduced; sliders drive the equaliser and are remembered
  try {
    const startBass = editor.engine.bass.gain.value;
    editor.setSound({ ...editor.sound, bass: -9, treble: 4, clicks: 0.3 });
    await sleep(250);
    const eq = { bass: editor.engine.bass.gain.value, treble: editor.engine.treble.gain.value, clicks: editor.engine.clicks.gain.value };
    const stored = JSON.parse(localStorage.getItem("mcs.sound") ?? "{}");
    (document.querySelector("#sound") as HTMLDetailsElement).open = true;
    await window.mcs.smokeShot("sound-panel");
    (document.querySelector("#sound") as HTMLDetailsElement).open = false;
    report.checks.soundSettings = Math.abs(startBass + 6) < 0.5 && Math.abs(eq.bass + 9) < 0.5 && Math.abs(eq.treble - 4) < 0.5 && Math.abs(eq.clicks - 0.3) < 0.05 && stored.bass === -9 && document.querySelector("#snd-bass-v")!.textContent === "-9 dB";
    (report as unknown as { sound: unknown }).sound = { startBass, ...eq };
    report.ok = report.ok && report.checks.soundSettings;
  } catch (e) {
    report.errors.push(`sound: ${String(e)}`);
    report.ok = false;
  }
  // themes: every look applies to the page and the canvas, and the choice is remembered
  try {
    const { applyTheme } = await import("./theme");
    const { THEME_IDS, THEMES } = await import("../core/themes");
    const canvas = document.querySelector<HTMLCanvasElement>("#timeline")!;
    const results: Record<string, boolean> = {};
    for (const id of THEME_IDS) {
      applyTheme(id);
      await sleep(150);
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const px = canvas.getContext("2d")!.getImageData(Math.round(canvas.width * 0.6), 4, 1, 1).data;
      const want = THEMES[id].canvas.bg;
      const hex = "#" + [px[0], px[1], px[2]].map((v) => v!.toString(16).padStart(2, "0")).join("");
      const rgb = [1, 3, 5].map((i) => parseInt(THEMES[id].bg.slice(i, i + 2), 16)).join(", ");
      results[id] = bodyBg === `rgb(${rgb})` && (hex === want || px[3] !== 0) && (document.querySelector<HTMLSelectElement>("#theme-select")!.value === id) && localStorage.getItem("mcs.theme") === id;
      await window.mcs.smokeShot(`theme-${id}`);
    }
    applyTheme("studio");
    report.checks.themes = Object.values(results).every(Boolean) && Object.keys(results).length === 7;
    (report as unknown as { themes: unknown }).themes = results;
    report.ok = report.ok && report.checks.themes;
  } catch (e) {
    report.errors.push(`themes: ${String(e)}`);
    report.ok = false;
  }
  // hidden toolbars really disappear (.toolbar sets display: flex, which used to beat the hidden attribute)
  report.checks.hiddenRespected = getComputedStyle(document.querySelector("#mods-progress")!).display === "none";
  report.ok = report.ok && report.checks.hiddenRespected;
  // drag and drop: the overlay shows while dragging; a File without a real path (not dropped from disk) is refused
  try {
    const dt = new DataTransfer();
    dt.items.add(new File(["x"], "forged.wav", { type: "audio/wav" }));
    window.dispatchEvent(new DragEvent("dragenter", { dataTransfer: dt, bubbles: true }));
    const shown = !document.querySelector<HTMLElement>("#drop-overlay")!.hidden;
    await window.mcs.smokeShot("drop-overlay");
    window.dispatchEvent(new DragEvent("dragleave", { dataTransfer: dt, bubbles: true }));
    const hidden = document.querySelector<HTMLElement>("#drop-overlay")!.hidden;
    const forged = await window.mcs.openDropped(new File(["x"], "forged.wav"), "editor");
    report.checks.dragAndDrop = shown && hidden && !forged.ok;
    report.ok = report.ok && report.checks.dragAndDrop;
  } catch (e) {
    report.errors.push(`drag and drop: ${String(e)}`);
    report.ok = false;
  }
  // Maestro (VR) tab: render its state (read-only overview; no build or install)
  try {
    await window.mcs.smokeShot("editor");
    document.querySelector<HTMLButtonElement>('nav button[data-tab="game"]')?.click();
    await sleep(2500);
    const rows = document.querySelectorAll("#g-songs tr").length;
    report.checks.gameTabRendered = !!document.querySelector("#g-compat .badge") && document.querySelector("#g-rebuild") !== null;
    (report as unknown as { gameTab: unknown }).gameTab = { compat: document.querySelector("#g-compat")?.textContent, mod: document.querySelector("#g-mod")?.textContent, songs: rows };
    await window.mcs.smokeShot("game");
    report.ok = report.ok && report.checks.gameTabRendered;
    // Maestro's own songs as study copies (only when the smoke run points at an installed game)
    const ov = await window.mcs.gameOverview();
    if (ov.ok && ov.value.status && ov.value.status.compat !== "NOT_FOUND") {
      document.querySelector<HTMLButtonElement>('nav button[data-tab="editor"]')?.click();
      await sleep(200);
      await editor.openGameSongs();
      await sleep(200);
      const listed = document.querySelectorAll("#game-songs-list option").length;
      const dvorak = [...document.querySelectorAll<HTMLOptionElement>("#game-songs-list option")].find((o) => /Dvorak_FromTheNewWorld/.test(o.value));
      await window.mcs.smokeShot("game-songs");
      editor.dirty = false; // no "Discard unsaved changes?" prompt in an unattended run
      await editor.openGameSong(dvorak?.value ?? "");
      await sleep(400);
      editor.view.startMs = 20000;
      editor.render();
      await sleep(150);
      await window.mcs.smokeShot("game-song-opened");
      const exportable = await window.mcs.validateProject(editor.project);
      report.checks.gameSongOpened =
        listed > 40 && editor.project.difficulties.length === 4 && editor.notes.length > 100 && !!editor.peaks && editor.audioPath === null && exportable.some((i) => /study copy/.test(i.message));
      (report as unknown as { gameSong: unknown }).gameSong = { listed, notes: editor.notes.length, sides: editor.sides.length, dynamics: editor.dynamics.length, audio: !!editor.peaks, blocked: exportable.some((i) => /study copy/.test(i.message)) };
      report.ok = report.ok && report.checks.gameSongOpened;
    }
    if (rows > 0 && !document.querySelector<HTMLButtonElement>("#g-rebuild")!.disabled) {
      // build only (staging in the isolated data folder) — never install from the smoke test
      document.querySelector<HTMLButtonElement>("#g-rebuild")!.click();
      const t0 = Date.now();
      await sleep(500);
      while (document.body.classList.contains("busy") && Date.now() - t0 < 90_000) await sleep(250);
      const ov = await window.mcs.gameOverview();
      const states = ov.ok ? ov.value.songs.map((s) => s.state) : [];
      report.checks.gameRebuildWorked = ov.ok && !!ov.value.lastBuild?.ok && states.every((s) => s === "BUILT");
      (report as unknown as { gameBuild: unknown }).gameBuild = ov.ok ? { lastBuild: ov.value.lastBuild, states, ms: Date.now() - t0 } : ov;
      await window.mcs.smokeShot("game-built");
      report.ok = report.ok && report.checks.gameRebuildWorked;
    }
    // opening an installed song in the editor (read-only; only runs when the songs folder has one)
    const list = await window.mcs.modsInstalled();
    const song = list.ok ? list.value.find((x) => x.valid) : undefined;
    if (song) {
      editor.dirty = false;
      document.querySelector<HTMLButtonElement>('nav button[data-tab="editor"]')?.click();
      await editor.openSong(song.id);
      await sleep(400);
      report.checks.openSongInEditor = editor.project.meta.id === song.id && editor.project.difficulties.length > 0 && (!song.hasAudio || !!editor.peaks) && editor.projectPath === null;
      // a package with a cover opens with its thumbnail (cover copied to the app data folder, allowed for export)
      if (editor.project.cover) {
        await sleep(100);
        const img = document.querySelector<HTMLImageElement>("#cover-img")!;
        report.checks.coverOpened = !img.hidden && img.src.startsWith("data:image/") && !document.querySelector<HTMLButtonElement>("#btn-cover-remove")!.hidden;
        report.ok = report.ok && report.checks.coverOpened;
      }
      (report as unknown as { opened: unknown }).opened = { id: song.id, notes: editor.notes.length, audio: !!editor.peaks };
      await window.mcs.smokeShot("editor-opened");
      report.ok = report.ok && report.checks.openSongInEditor;
      // auto-map on the opened song: tempo detection + generated notes, undoable in one step
      if (song.hasAudio) {
        editor.project.difficulties[editor.diffIndex]!.notes = [];
        editor.project.timing = { bpm: 100, offsetMs: 0, snap: 4 };
        (document.querySelector("#automap") as HTMLDetailsElement).open = true;
        await window.mcs.smokeShot("automap-panel");
        await editor.runAutoMap();
        const generated = editor.notes.length;
        const bpm = editor.project.timing.bpm;
        await window.mcs.smokeShot("automap-result");
        editor.undo();
        report.checks.autoMap = generated > 0 && editor.notes.length === 0 && editor.project.timing.bpm === 100;
        (report as unknown as { automap: unknown }).automap = { generated, bpm };
        report.ok = report.ok && report.checks.autoMap;

        // editor tools on the opened song (37 alternating Down/Up taps); reopen it, the checks above emptied it
        editor.dirty = false;
        await editor.openSong(song.id);
        await sleep(300);
        const d = editor.project.difficulties[editor.diffIndex]!;
        const original = d.notes;
        // Maestro warnings: a hold and four notes at once are flagged while mapping
        d.notes = [...original, { t: 30000, lane: 1, type: "hold", durationMs: 500 }, ...[0, 1, 2, 3].map((lane) => ({ t: 32000, lane, type: "tap" as const }))];
        editor.syncForm();
        const warn = document.querySelector("#maestro-warnings")!.textContent ?? "";
        report.checks.maestroWarnings = /5 notes Maestro can't play/.test(warn) && document.querySelectorAll("#maestro-list li").length >= 2;
        editor.view.startMs = 29000;
        editor.render();
        await window.mcs.smokeShot("maestro-warnings");
        d.notes = original;
        editor.syncForm();
        // selection: select all → mirror (Down ↔ Up) → undo; copy two notes → paste at 20 s → undo
        editor.view.startMs = -200;
        const firstLane = editor.notes[0]!.lane;
        editor.selectAll();
        editor.mirrorSelection();
        const mirrored = editor.notes[0]!.lane === 3 - firstLane && editor.selection.size === original.length;
        await window.mcs.smokeShot("selection");
        editor.undo();
        editor.selection.clear();
        for (const n of original.slice(0, 2)) editor.selection.add(`${n.t}:${n.lane}`);
        editor.copySelection();
        editor.engine.seek(20500); // between the song's notes, so pasted notes do not replace identical ones
        editor.paste();
        const pasted = editor.notes.length - original.length;
        editor.undo();
        editor.selection.clear();
        report.checks.selectionTools = mirrored && editor.notes[0]!.lane === firstLane && pasted >= 1 && editor.notes.length === original.length;
        (report as unknown as { tools: unknown }).tools = { mirrored, pasted };
        // auto-map for Easy, Normal and Hard at once
        for (const x of editor.project.difficulties) x.notes = [];
        (document.querySelector("#automap-target") as HTMLSelectElement).value = "all";
        await editor.runAutoMap();
        const byId = Object.fromEntries(editor.project.difficulties.map((x) => [x.id, x.notes.length]));
        report.checks.autoMapAll = (byId.easy ?? 0) > 0 && (byId.normal ?? 0) > 0 && (byId.hard ?? 0) > 0 && (byId.easy ?? 0) <= (byId.hard ?? 0);
        (report as unknown as { autoMapAll: unknown }).autoMapAll = byId;
        const extras = editor.project.difficulties.map((x) => [x.id, x.dynamics?.length ?? 0, x.cues?.length ?? 0]);
        report.checks.autoMapElements = extras.every(([, , c]) => (c as number) > 0);
        (report as unknown as { autoMapElements: unknown }).autoMapElements = extras;
        report.ok = report.ok && report.checks.autoMapElements;
        await window.mcs.smokeShot("automap-elements");
        editor.undo();
        // game preview: notes fall towards the hit line; a key press is judged (on the song's own notes)
        editor.dirty = false;
        await editor.openSong(song.id);
        await sleep(300);
        if (!editor.panel.open) editor.togglePreview();
        editor.engine.seek(3000);
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "k" })); // conduct with the keys
        await editor.engine.play();
        await sleep(900);
        const next = editor.panel.play?.notes.find((n) => n.t > editor.engine.positionMs());
        if (next) window.dispatchEvent(new KeyboardEvent("keydown", { key: { 0: "ArrowDown", 1: "ArrowLeft", 2: "ArrowRight", 3: "ArrowUp" }[next.lane as 0 | 1 | 2 | 3] }));
        const notesBefore = editor.notes.length;
        await window.mcs.smokeShot("game-preview");
        const p = editor.panel.play;
        (report as unknown as { preview: unknown }).preview = { open: editor.panel.open, hasPlay: !!p, counts: p?.counts, wrong: p?.wrong, pos: Math.round(editor.engine.positionMs()), next: next?.t, playing: editor.engine.playing };
        report.checks.gamePreview = editor.panel.open && !!p && p.counts.perfect + p.counts.good + p.wrong >= 1 && editor.notes.length === notesBefore;
        editor.engine.pause();
        editor.panel.setConducting(false);
        // performers: picked in the preview, kept by the app for this song, shown on the game tab; the other view draws too
        const picker = () => document.querySelector<HTMLSelectElement>("#stage-performers select")!;
        picker().value = "choir";
        picker().dispatchEvent(new Event("change"));
        await sleep(400);
        const kept = await window.mcs.gameEnsembles();
        await window.mcs.smokeShot("stage-choir");
        picker().value = "custom";
        picker().dispatchEvent(new Event("change"));
        const boxes = document.querySelectorAll("#stage-performers input[type=checkbox]").length;
        const view = document.querySelector<HTMLSelectElement>("#preview-view")!;
        view.value = "lanes";
        view.dispatchEvent(new Event("change"));
        await sleep(150);
        const lanes = editor.panel.view;
        view.value = "stage";
        view.dispatchEvent(new Event("change"));
        editor.setEnsemble("orchestra");
        await sleep(300);
        const back = await window.mcs.gameEnsembles();
        report.checks.performers = kept.ok && kept.value[song.id] === "choir" && back.ok && !(song.id in back.value) && boxes === 7 && lanes === "lanes" && editor.panel.view === "stage";
        (report as unknown as { performers: unknown }).performers = { kept, back, boxes };
        report.ok = report.ok && report.checks.performers;
        // Play after the song ended starts from the beginning, with every note open (PR #3 review)
        editor.engine.seek(editor.engine.durationMs);
        editor.panel.setConducting(true);
        await editor.engine.play();
        await sleep(200);
        report.checks.previewFromEnd = !!editor.panel.play && editor.panel.play.counts.miss === 0 && editor.engine.positionMs() < 1000;
        editor.engine.pause();
        editor.panel.setConducting(false);
        report.ok = report.ok && report.checks.previewFromEnd && !!report.checks.maestroWarnings && !!report.checks.selectionTools && !!report.checks.autoMapAll && !!report.checks.gamePreview;
        // game elements: both hands, no small blue notes (no button, no key), a diagonal, a side change, long lines and circles, drawn and kept per difficulty
        editor.engine.pause();
        const before = editor.notes.length;
        editor.selection.clear();
        editor.selection.add(`${editor.notes[0]!.t}:${editor.notes[0]!.lane}`);
        editor.styleSelection("accent2");
        const accented = editor.notes.find((n) => n.accent === 2);
        editor.selection.clear();
        editor.selection.add(`${editor.notes[1]!.t}:${editor.notes[1]!.lane}`);
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "l" }));
        const low = !document.querySelector("#sel-low") && !editor.notes.some((n) => n.low);
        editor.selection.clear();
        editor.engine.seek(1500);
        editor.setSideAtPlayhead(40);
        editor.addDynamicsAtPlayhead("sustain", 4);
        editor.engine.seek(3500);
        editor.addDynamicsAtPlayhead("cut", 0, 140);
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "z" })); // DownLeft at the playhead
        const lineSide = editor.dynamics[0]!.side; // beside the notes: they are far left, so the line is at the centre
        // the H, B and C keys, then drawing in the timeline: Shift+drag a blue line, click a circle, click it away again
        editor.engine.seek(5000);
        for (const key of ["h", "c"]) window.dispatchEvent(new KeyboardEvent("keydown", { key }));
        editor.engine.seek(6000);
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "b" })); // refused: the yellow line is still there
        editor.view.startMs = 0;
        const rect = editor.canvas.getBoundingClientRect();
        const row = LAYOUT.rulerH + LAYOUT.waveH, xAt = (ms: number) => rect.left + LAYOUT.gutter + ms * editor.view.pxPerMs;
        const mouse = (type: string, ms: number, y: number, shiftKey = false) => editor.canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, shiftKey, clientX: xAt(ms), clientY: rect.top + row + y }));
        mouse("mousedown", 8000, 24, true);
        mouse("mousemove", 9500, 24, true);
        mouse("mouseup", 9500, 24, true);
        mouse("mousedown", 10500, 46);
        const twoCues = editor.cues.length;
        mouse("mousedown", 10500, 46);
        const drawn = { lines: editor.dynamics.map((d) => [d.t, d.endT, d.kind, d.side]), twoCues, cues: editor.cues };
        const drawnOk = JSON.stringify(drawn.lines) === JSON.stringify([[1500, 3500, "sustain", 90], [3500, 3500, "cut", 140], [5000, 7000, "sustain", 90], [8000, 9500, "contain", 90]]) && twoCues === 2 && drawn.cues.length === 1 && drawn.cues[0]!.t === 5000 && lineSide === 90;
        await sleep(100);
        const diag = editor.notes.some((n) => n.lane === 4);
        editor.view.startMs = 0;
        editor.render();
        await sleep(150);
        await window.mcs.smokeShot("game-elements");
        const orcItems = document.querySelectorAll("#orc-list li").length;
        editor.engine.seek(4600);
        await sleep(200);
        await window.mcs.smokeShot("game-elements-preview");
        report.checks.gameElements = !!accented && low && diag && editor.sides.length === 1 && editor.sides[0]!.side === 40 && drawnOk && orcItems === 6 && editor.notes.length === before + 1;
        (report as unknown as { gameElements: unknown }).gameElements = { accented: !!accented, low, diag, sides: editor.sides, drawn, orcItems };
        report.ok = report.ok && report.checks.gameElements;
      }
    }
  } catch (e) {
    report.errors.push(`game tab: ${String(e)}`);
    report.ok = false;
  }
  // correcting a phrase with the preview open, on a song made here (so it also runs where no songs are installed)
  try {
    document.querySelector<HTMLButtonElement>('nav button[data-tab="editor"]')?.click();
    editor.dirty = false;
    document.querySelector<HTMLButtonElement>("#btn-new")!.click();
    const wav = makeSineWav({ durationMs: 24_000, freq: 220, sampleRate: 22050, clickBpm: 126 });
    editor.project.meta = { id: "qa-song", title: "QA Song", artist: "Synthetic", mapper: "Smoke test", version: "1.0.0" };
    editor.project.timing = { bpm: 126, offsetMs: 430, snap: 4 }; // an offset that is not zero
    await editor.loadAudio({ path: "qa.wav", name: "qa.wav", bytes: wav.buffer.slice(0) as ArrayBuffer });
    const beat = 60000 / 126;
    editor.project.difficulties[0]!.notes = Array.from({ length: 48 }, (_, i) => ({ t: Math.round(430 + i * beat), lane: [0, 3, 1, 2][i % 4]!, type: "tap" as const, ...(i % 8 === 0 ? { accent: 2 as const } : {}) }));
    editor.syncForm();
    await correctionLoop(editor, report, sleep);
    editor.dirty = false;
  } catch (e) {
    report.errors.push(`correction loop: ${String((e as Error).stack ?? e)}`);
  }
  report.ok = report.ok && ["correctionLoop", "loopPlayback", "previewLayers", "previewClosed"].every((c) => report.checks[c]);
  window.mcs.smokeReport(report);
}

/**
 * The way a mapper corrects a phrase, with real events: click a gesture in the preview, move it, undo, redo, loop it.
 * Also the loop itself: the browser's audio node has to be where the editor's clock says it is.
 */
async function correctionLoop(editor: Editor, report: { checks: Record<string, boolean> }, sleep: (ms: number) => Promise<unknown>): Promise<void> {
  const info: Record<string, unknown> = {};
  (report as unknown as { correction: unknown }).correction = info;
  const key = (k: string, o: KeyboardEventInit = {}) => window.dispatchEvent(new KeyboardEvent("keydown", { key: k, ...o }));
  const inPreview = (k: string) => editor.panel.hits.find(k);
  const clickPreview = (k: string, o: MouseEventInit = {}) => {
    const at = inPreview(k), box = editor.panel.canvas.getBoundingClientRect();
    if (at) editor.panel.canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: box.left + at.x, clientY: box.top + at.y, ...o }));
    return !!at;
  };
  // click a coming gesture: it is selected and brought into view, and the playback stays where it is
  editor.engine.pause();
  editor.engine.seek(4700);
  editor.view.startMs = 20_000; // somewhere else
  await sleep(80);
  const target = editor.notes.find((n) => n.t > 5000)!, k0 = refKey({ kind: "note", t: target.t, lane: target.lane });
  const clicked = clickPreview(k0);
  await sleep(80);
  const x = (target.t - editor.view.startMs) * editor.view.pxPerMs, inView = x > 0 && x < editor.canvas.clientWidth - LAYOUT.gutter;
  const selected = editor.selection.size === 1 && editor.selection.has(`${target.t}:${target.lane}`) && Math.round(editor.engine.positionMs()) === 4700;
  await window.mcs.smokeShot("preview-selected");
  // one grid step later, undo, redo: the preview shows each state at once, and the selection stays on the note
  const step = 60000 / editor.project.timing.bpm / editor.project.timing.snap, k1 = refKey({ kind: "note", t: Math.round(target.t + step), lane: target.lane });
  const shown = async () => { await sleep(80); return { old: !!inPreview(k0), moved: !!inPreview(k1), sel: editor.selection.size }; };
  key(".");
  const moved = await shown();
  key("z", { ctrlKey: true });
  const undone = await shown();
  key("y", { ctrlKey: true });
  const redone = await shown();
  key("z", { ctrlKey: true });
  // loop around it: from beat to beat, and the music really starts at A
  key("L", { shiftKey: true });
  const loop = { ...editor.loop };
  Object.assign(info, { clicked, selected, inView, moved, undone, redone, loop });
  const ok = (v: { old: boolean; moved: boolean; sel: number }, wantMoved: boolean) => v.moved === wantMoved && v.old === !wantMoved && v.sel === 1;
  report.checks.correctionLoop = clicked && selected && inView && ok(moved, true) && ok(undone, false) && ok(redone, true) && loop.on && loop.a! < target.t && loop.b! > target.t;

  // the loop: many jumps in a short time, the position compared with the audio clock alone
  editor.loop = { a: 5000, b: 5400, on: false };
  editor.toggleLoop();
  editor.engine.seek(4900);
  await editor.engine.play(); // outside the loop: starts at A
  const t0 = editor.engine.ctx.currentTime, p0 = editor.engine.positionMs();
  let worst = 0, outside = 0;
  for (let i = 0; i < 30; i++) {
    await sleep(60);
    const t = editor.engine.ctx.currentTime, p = editor.engine.positionMs(), linear = Math.max(0, (t - t0) * 1000 - 50);
    const want = 5000 + (linear % 400), d = Math.abs(p - want);
    worst = Math.max(worst, Math.min(d, 400 - d));
    if (p < 5000 || p >= 5400) outside++;
  }
  // rapid seeking while it plays leaves one sound and the right place
  for (let i = 0; i < 25; i++) editor.engine.seek(2000 + i * 300);
  const at = editor.engine.ctx.currentTime;
  await sleep(300);
  const drift = Math.abs(editor.engine.positionMs() - (2000 + 24 * 300 + Math.max(0, (editor.engine.ctx.currentTime - at) * 1000 - 50)));
  editor.engine.pause();
  // the same loop in an offline audio graph: a buffer whose value is its own time shows where the node really is
  const rate = 44100, off = new OfflineAudioContext(1, rate * 6, rate), ramp = off.createBuffer(1, rate * 4, rate), data = ramp.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = i / data.length;
  const node = off.createBufferSource(), clock = new SongClock();
  node.buffer = ramp;
  node.connect(off.destination);
  Object.assign(node, { loop: true, loopStart: 1.2, loopEnd: 1.9 });
  node.start(0.05, 0.5);
  clock.durationMs = 4000;
  clock.start(0.05, 500, { fromMs: 1200, toMs: 1900 });
  const out = (await off.startRendering()).getChannelData(0);
  let nodeError = 0;
  for (let i = Math.round(rate * 0.06); i < out.length; i += 441) {
    const d = Math.abs(out[i]! * 4000 - clock.positionAt(i / rate));
    nodeError = Math.max(nodeError, Math.min(d, Math.abs(700 - d)));
  }
  Object.assign(info, { loopWorstMs: worst, outside, seekDriftMs: drift, nodeErrorMs: nodeError, startedAt: Math.round(p0) });
  report.checks.loopPlayback = Math.round(p0) === 5000 && worst < 12 && outside === 0 && drift < 15 && nodeError < 0.1;
  // markers that cannot make a loop are refused
  editor.loop = { a: 5000, b: null, on: false };
  editor.setLoopPoint("b", 5050);
  const tooClose = !editor.loop.on;
  editor.setLoopPoint("b", 3000); // the wrong way round
  const swapped = editor.loop.a === 3000 && editor.loop.b === 5000;
  editor.setLoopPoint("b", 9e9);
  const clamped = editor.loop.b === Math.round(editor.durationMs);
  document.querySelector<HTMLButtonElement>("#btn-loop-clear")!.click();
  report.checks.loopPlayback = report.checks.loopPlayback && tooClose && swapped && clamped && editor.loop.a === null && !editor.engine.looping;

  // layers: switching one off hides its events and leaves the map alone
  editor.engine.seek(6000);
  editor.addDynamicsAtPlayhead("sustain", 2);
  editor.engine.seek(7500);
  editor.addCue(7500, "cello");
  editor.engine.seek(6500);
  await sleep(80);
  const line = refKey({ kind: "line", t: editor.dynamics[0]!.t, what: "sustain" }), circle = refKey({ kind: "circle", t: editor.cues[0]!.t });
  const map = JSON.stringify(editor.project), before = !!inPreview(line) && !!inPreview(circle);
  const layer = (id: string) => document.querySelector<HTMLInputElement>(`#layer-${id}`)!.click();
  layer("lines");
  layer("circles");
  await sleep(80);
  const hidden = !inPreview(line) && !inPreview(circle);
  layer("lines");
  layer("circles");
  await sleep(80);
  const back = !!inPreview(line) && !!inPreview(circle);
  // a line picked in the preview can be changed in the bar under the timeline
  clickPreview(line);
  const kind = document.querySelector<HTMLSelectElement>("#sel-line-kind")!;
  const sameMap = JSON.stringify(editor.project) === map;
  kind.value = "contain";
  kind.dispatchEvent(new Event("change"));
  const changed = editor.dynamics[0]!.kind === "contain" && editor.element?.kind === "line";
  Object.assign(info, { before, hidden, back, sameMap, changed });
  report.checks.previewLayers = before && hidden && back && sameMap && changed;

  // another difficulty: the timeline and the preview change together; a closed preview draws nothing and keeps the zoom
  const input = document.querySelector<HTMLInputElement>("#new-diff-id")!;
  input.value = "qa";
  document.querySelector<HTMLButtonElement>("#btn-add-diff")!.click();
  await sleep(80);
  const label = () => document.querySelector("#pv-diff")!.textContent;
  const empty = label() === "Qa" && editor.notes.length === 0 && /no gestures yet/.test(document.querySelector("#pv-message")!.textContent ?? "") && editor.panel.hits.size === 0;
  document.querySelector<HTMLButtonElement>("#diff-tabs button")!.click();
  await sleep(80);
  const first = label() === editor.project.difficulties[0]!.name && editor.panel.hits.size > 0;
  const zoom = editor.view.pxPerMs, start = editor.view.startMs;
  editor.togglePreview();
  const frames = editor.panel.frames;
  editor.engine.seek(6000);
  editor.view.startMs = start;
  await sleep(200);
  const still = editor.panel.frames === frames && editor.view.pxPerMs === zoom && editor.view.startMs === start;
  editor.togglePreview();
  editor.setFocus(true);
  await sleep(120);
  const big = editor.panel.canvas.clientWidth > editor.canvas.clientWidth * 0.5 && LAYOUT.compact;
  await window.mcs.smokeShot("focus");
  editor.setFocus(false);
  await sleep(80);
  Object.assign(info, { empty, first, still, big });
  report.checks.previewClosed = empty && first && still && big && editor.view.pxPerMs === zoom && editor.panel.frames > frames;
}
