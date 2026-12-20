import { describe, expect, it } from "vitest";
import { exportPackage } from "../src/core/exporter";
import { sha256Hex } from "../src/core/hash";
import { buildIndex, packageUrl } from "../src/core/index-builder";
import { validateIndex } from "../src/core/validate";
import { sampleProject } from "./helpers";

function zip(opts: { id?: string; version?: string; audio?: boolean; freq?: number } = {}) {
  const { project, audio } = sampleProject({ id: opts.id, version: opts.version, freq: opts.freq });
  const r = exportPackage(project, audio, { includeAudio: opts.audio ?? true });
  return { fileName: r.fileName, bytes: r.zip };
}
const BASE = "https://github.com/me/songs/releases/download/v1/";

describe("index.json generator", () => {
  it("lists both variants of a song with URLs, hashes and sizes, and matches the schema", () => {
    const full = zip(), noaudio = zip({ audio: false });
    const { index, skipped } = buildIndex([full, noaudio], BASE, sha256Hex, new Date("2026-12-20T10:00:00Z"));
    expect(skipped).toEqual([]);
    expect(index.generatedAt).toBe("2026-12-20T10:00:00.000Z");
    expect(index.songs).toHaveLength(1);
    const s = index.songs[0]!;
    expect(s.id).toBe("synth.test-song");
    expect(s.packages.map((p) => p.variant)).toEqual(["full", "noaudio"]);
    expect(s.packages[0]).toEqual({ variant: "full", url: `${BASE}synth.test-song-1.0.0.zip`, sha256: sha256Hex(full.bytes), sizeBytes: full.bytes.length });
    expect(validateIndex(index).ok).toBe(true);
  });

  it("keeps only the newest version of a song", () => {
    const { index, skipped } = buildIndex([zip({ version: "1.0.0" }), zip({ version: "1.2.0" }), zip({ version: "1.1.0" })], BASE, sha256Hex);
    expect(index.songs.map((s) => s.version)).toEqual(["1.2.0"]);
    expect(skipped.map((x) => x.fileName).sort()).toEqual(["synth.test-song-1.0.0.zip", "synth.test-song-1.1.0.zip"]);
  });

  it("skips invalid files and variants that disagree, with a reason", () => {
    const junk = { fileName: "notes.zip", bytes: new Uint8Array([1, 2, 3]) };
    const other = zip({ audio: false, freq: 523 }); // same id and version, different audio
    other.fileName = "synth.test-song-1.0.0-other-noaudio.zip";
    const { index, skipped } = buildIndex([zip(), junk, other, zip()], BASE, sha256Hex);
    expect(index.songs).toHaveLength(1);
    expect(index.songs[0]!.packages).toHaveLength(1);
    const reasons = Object.fromEntries(skipped.map((x) => [x.fileName, x.reason]));
    expect(reasons["notes.zip"]).toMatch(/not a valid song ZIP/);
    expect(reasons["synth.test-song-1.0.0-other-noaudio.zip"]).toMatch(/audio hash differs/);
    expect(skipped.some((x) => /already listed/.test(x.reason))).toBe(true);
  });

  it("sorts songs by title and refuses a plain-http address", () => {
    const { index } = buildIndex([zip({ id: "zz-song" }), zip({ id: "aa-song" })], BASE, sha256Hex);
    expect(index.songs.map((s) => s.id)).toEqual(["aa-song", "zz-song"]); // same title, then id
    expect(() => buildIndex([zip()], "http://example.com/songs", sha256Hex)).toThrow(/https/);
    expect(() => buildIndex([zip()], "not a url", sha256Hex)).toThrow(/valid address/);
    expect(buildIndex([zip()], "http://localhost:8080/x", sha256Hex).index.songs).toHaveLength(1);
  });

  it("joins the base URL with an encoded file name", () => {
    expect(packageUrl("https://h/a/", "my song 1.0.0.zip")).toBe("https://h/a/my%20song%201.0.0.zip");
    expect(packageUrl("https://h/a", "x.zip")).toBe("https://h/a/x.zip");
  });
});
