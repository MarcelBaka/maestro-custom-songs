import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/core/hash";
import { validateBeatmap, validateIndex, validatePackageFiles, validateSongManifest } from "../src/core/validate";

const root = join(__dirname, "..", "fixtures", "contracts");
interface Case { name: string; kind: string; path: string; valid: boolean; codes: string[]; audioDurationMs?: number; requireAudio?: boolean }
const { cases } = JSON.parse(readFileSync(join(root, "cases.json"), "utf8")) as { cases: Case[] };

function run(c: Case) {
  if (c.kind === "package") {
    const dir = join(root, c.path);
    const files = new Map(readdirSync(dir).map((f) => [f, new Uint8Array(readFileSync(join(dir, f)))]));
    return validatePackageFiles(files, sha256Hex, { requireAudio: c.requireAudio });
  }
  const v = JSON.parse(readFileSync(join(root, c.path), "utf8"));
  if (c.kind === "song") return validateSongManifest(v);
  if (c.kind === "beatmap") return validateBeatmap(v, c.audioDurationMs);
  return validateIndex(v);
}

describe("shared contract cases (TS validator)", () => {
  it("has cases for every schema", () => {
    for (const k of ["song", "beatmap", "index", "package"]) expect(cases.some((c) => c.kind === k)).toBe(true);
  });
  for (const c of cases) {
    it(`${c.name} → ${c.valid ? "valid" : c.codes.join(",")}`, () => {
      const r = run(c);
      expect(r.ok).toBe(c.valid);
      expect([...new Set(r.issues.map((i) => i.code))].sort()).toEqual([...c.codes].sort());
    });
  }
});
