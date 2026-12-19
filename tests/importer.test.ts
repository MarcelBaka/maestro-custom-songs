import { describe, expect, it } from "vitest";
import { CustomSongsError } from "../src/core/errors";
import { buildPackageFiles, exportPackage } from "../src/core/exporter";
import { sha256Hex } from "../src/core/hash";
import { projectFromPackage } from "../src/core/importer";
import { serializeProject, sortNotes } from "../src/core/project";
import { safeUnzip } from "../src/core/zip";
import { sampleProject } from "./helpers";

const enc = new TextEncoder();

describe("opening a song package in the editor", () => {
  it("export → open gives back the same project (meta, timing, every difficulty and note)", () => {
    const { project, audio } = sampleProject();
    const files = safeUnzip(exportPackage(project, audio, { includeAudio: true }).zip);
    const r = projectFromPackage(files, sha256Hex);
    expect(r.audioFile).toBe("audio.wav");
    expect(r.warnings).toEqual([]);
    const expected = { ...project, difficulties: project.difficulties.map((d) => ({ ...d, notes: sortNotes(d.notes) })) };
    expect(serializeProject(r.project)).toBe(serializeProject(expected));
    expect(files.get(r.audioFile!)).toEqual(audio);
  });

  it("opens a package without audio and reports that the audio is missing", () => {
    const { project, audio } = sampleProject();
    const r = projectFromPackage(safeUnzip(exportPackage(project, audio, { includeAudio: false }).zip), sha256Hex);
    expect(r.audioFile).toBeNull();
    expect(r.project.audio).toEqual({ path: "audio.wav", durationMs: 4000, sha256: sha256Hex(audio) });
  });

  it("keeps note times when difficulties used different timing, and says so", () => {
    const { project, audio } = sampleProject();
    const { files } = buildPackageFiles(project, audio, true);
    const hard = JSON.parse(new TextDecoder().decode(files.get("hard.beatmap.json")!));
    hard.timing = { bpm: 90, offsetMs: 30, snap: 3 };
    files.set("hard.beatmap.json", enc.encode(JSON.stringify(hard)));
    const r = projectFromPackage(files, sha256Hex);
    expect(r.project.timing).toEqual({ bpm: 120, offsetMs: 0, snap: 4 });
    expect(r.project.difficulties[1]!.notes).toEqual([{ t: 250, lane: 3, type: "tap" }]);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain("Hard");
  });

  it("refuses an invalid package instead of opening half of it", () => {
    const { project, audio } = sampleProject();
    const { files } = buildPackageFiles(project, audio, true);
    files.delete("hard.beatmap.json");
    try {
      projectFromPackage(files, sha256Hex);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(CustomSongsError);
      expect((e as CustomSongsError).issues?.map((i) => i.code)).toContain("E_MISSING_FILE");
    }
  });

  it("refuses audio that does not match song.json", () => {
    const { project, audio } = sampleProject();
    const { files } = buildPackageFiles(project, audio, true);
    files.set("audio.wav", audio.slice(0, audio.length - 10));
    expect(() => projectFromPackage(files, sha256Hex)).toThrow(CustomSongsError);
  });
});
