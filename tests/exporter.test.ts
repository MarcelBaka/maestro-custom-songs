import { describe, expect, it } from "vitest";
import { CustomSongsError } from "../src/core/errors";
import { exportPackage } from "../src/core/exporter";
import { sha256Hex } from "../src/core/hash";
import { parseProject, serializeProject, snapMs, snapLengthMs } from "../src/core/project";
import { validatePackageFiles } from "../src/core/validate";
import { wavDurationMs } from "../src/core/wav";
import { safeUnzip } from "../src/core/zip";
import { sampleProject } from "./helpers";

describe("project file (D3)", () => {
  it("save → reopen gives an identical project", () => {
    const { project } = sampleProject();
    const text = serializeProject(project);
    const reopened = parseProject(text);
    expect(serializeProject(reopened)).toBe(text);
    expect(reopened.difficulties[0]!.notes.map((n) => n.t)).toEqual([0, 500, 1000]);
  });
  it("rejects garbage", () => {
    expect(() => parseProject('{"formatVersion":9}')).toThrow();
  });
});

describe("snapping", () => {
  it("snaps to the nearest subdivision including offset", () => {
    const t = { bpm: 120, offsetMs: 10, snap: 4 as const };
    expect(snapLengthMs(t)).toBe(125);
    expect(snapMs(t, 70)).toBe(10);
    expect(snapMs(t, 80)).toBe(135);
    expect(snapMs({ bpm: 120, offsetMs: 0, snap: 3 }, 160)).toBe(167);
  });
});

describe("ZIP export (D5)", () => {
  it("exports with audio and the result passes validation", () => {
    const { project, audio } = sampleProject();
    const r = exportPackage(project, audio, { includeAudio: true });
    expect(r.fileName).toBe("synth.test-song-1.0.0.zip");
    const files = safeUnzip(r.zip);
    expect([...files.keys()].sort()).toEqual(["audio.wav", "hard.beatmap.json", "normal.beatmap.json", "song.json"]);
    const v = validatePackageFiles(files, sha256Hex, { requireAudio: true });
    expect(v.ok).toBe(true);
    expect(v.parsed!.manifest.audio.sha256).toBe(sha256Hex(audio));
    expect(wavDurationMs(files.get("audio.wav")!)).toBe(4000);
  });

  it("exports without audio and the result passes validation", () => {
    const { project, audio } = sampleProject();
    const r = exportPackage(project, audio, { includeAudio: false });
    expect(r.fileName).toBe("synth.test-song-1.0.0-noaudio.zip");
    const files = safeUnzip(r.zip);
    expect(files.has("audio.wav")).toBe(false);
    const v = validatePackageFiles(files, sha256Hex);
    expect(v.ok).toBe(true);
    expect(v.parsed!.hasAudio).toBe(false);
  });

  it("is deterministic", () => {
    const { project, audio } = sampleProject();
    expect(exportPackage(project, audio, { includeAudio: true }).sha256).toBe(exportPackage(project, audio, { includeAudio: true }).sha256);
  });

  for (const includeAudio of [true, false]) {
    it(`blocks export when a note is past the end (includeAudio=${includeAudio})`, () => {
      const { project, audio } = sampleProject();
      project.difficulties[0]!.notes.push({ t: 4001, lane: 0, type: "tap" });
      try {
        exportPackage(project, audio, { includeAudio });
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(CustomSongsError);
        expect((e as CustomSongsError).issues.map((i) => i.code)).toContain("E_NOTE_PAST_END");
      }
    });
  }

  it("blocks export when a hold note runs past the end", () => {
    const { project, audio } = sampleProject();
    project.difficulties[1]!.notes.push({ t: 3900, lane: 0, type: "hold", durationMs: 200 });
    expect(() => exportPackage(project, audio, { includeAudio: true })).toThrow(/validation/);
  });

  it("blocks export of an invalid song id", () => {
    const { project, audio } = sampleProject({ id: "Bad Id" });
    expect(() => exportPackage(project, audio, { includeAudio: true })).toThrow(/validation/);
  });
});

describe("live validation in the editor", () => {
  it("reports no issues for a good project and E_NOTE_PAST_END for a bad one", async () => {
    const { validateProject } = await import("../src/core/exporter");
    const { project } = sampleProject();
    expect(validateProject(project)).toEqual([]);
    project.difficulties[0]!.notes.push({ t: 5000, lane: 1, type: "tap" });
    expect(validateProject(project).map((i) => i.code)).toEqual(["E_NOTE_PAST_END"]);
    project.audio = null;
    expect(validateProject(project).map((i) => i.code)).toContain("E_MISSING_FILE");
  });
});
