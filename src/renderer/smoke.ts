import { addNote } from "../core/editing";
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
    for (const f of fixtures) {
      try {
        await editor.loadAudio({ path: f.name, name: f.name, bytes: f.bytes });
        const before = editor.engine.positionMs();
        await editor.engine.play();
        await sleep(400);
        const advanced = editor.engine.positionMs() - before;
        editor.engine.pause();
        report.formats[f.name] = {
          decoded: true,
          durationMs: Math.round(editor.engine.durationMs),
          playedMs: Math.round(advanced),
          contextState: editor.engine.ctx.state,
          ok: editor.engine.durationMs > 900 && advanced > 150,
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
    const clickAt = (x: number, y: number) =>
      editor.canvas.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: rect.left + 1 + x, clientY: rect.top + 1 + y }));
    const cx = LAYOUT.gutter + 120;
    const cy = LAYOUT.rulerH + LAYOUT.waveH + LAYOUT.laneH / 2; // first row = Up (lane 3)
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
      }
    }
  } catch (e) {
    report.errors.push(`game tab: ${String(e)}`);
    report.ok = false;
  }
  window.mcs.smokeReport(report);
}
