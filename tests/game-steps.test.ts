import { describe, expect, it } from "vitest";
import { nextStep, whyNot } from "../src/core/game-steps";
import type { GameOverview } from "../src/shared/api";

type Status = NonNullable<GameOverview["status"]>;
const song = { id: "a", title: "A", version: "1.0.0", valid: true, hasAudio: true, enabled: true, state: "BUILT" as const };
function overview(o: Partial<GameOverview> = {}, st: Partial<Status> | null = {}): GameOverview {
  const status: Status | null = st && { installDir: "D:/Maestro", compat: "COMPATIBLE_STATIC", running: false, mod: { state: "INSTALLED", path: "~mods/x.pak", sha256: "s1" }, conflicts: [], backups: [], ...st };
  return { gameRoot: "D:/Maestro", status, songs: [song], building: false, buildPending: false, lastBuild: { ok: true, pakSha256: "s1", warnings: [], pakPath: "x" }, ffmpeg: true, autoRebuild: false, orchestraMode: "reference", ensembles: {}, ...o };
}
const mod = (state: Status["mod"]["state"], sha256 = "s1") => ({ mod: { state, path: "~mods/x.pak", sha256 } });

describe("next step to the game", () => {
  it.each([
    ["no game yet", overview({ gameRoot: "" }, null), "detect", "todo"],
    ["game updated, mod inside", overview({}, { compat: "INCOMPATIBLE_BUILD" }), "remove", "blocked"],
    ["game updated, no mod", overview({}, { compat: "INCOMPATIBLE_BUILD", ...mod("NOT_INSTALLED") }), null, "blocked"],
    ["everything in the game", overview(), "launch", "ok"],
    ["in the game, running", overview({}, { running: true }), null, "ok"],
    ["songs changed", overview({ buildPending: true }), "rebuild", "todo"],
    ["never built", overview({ lastBuild: null }, mod("NOT_INSTALLED")), "rebuild", "todo"],
    ["built, not installed", overview({ lastBuild: { ok: true, pakSha256: "s2", warnings: [], pakPath: "x" } }), "install", "todo"],
    ["built while the game runs", overview({ lastBuild: { ok: true, pakSha256: "s2", warnings: [], pakPath: "x" } }, { running: true }), null, "todo"],
    ["built for an older game", overview({}, mod("INSTALLED_STALE")), "rebuild", "todo"],
    ["new build over an older game's", overview({ lastBuild: { ok: true, pakSha256: "s2", warnings: [], pakPath: "x" } }, mod("INSTALLED_STALE")), "install", "todo"],
    ["build failed", overview({ lastBuild: { ok: false, error: "boom", warnings: [], pakPath: "x" } }), "rebuild", "blocked"],
    ["file gone", overview({}, mod("MISSING")), "repair", "todo"],
    ["foreign file", overview({}, mod("FOREIGN", "zz")), null, "blocked"],
    ["changed file", overview({}, mod("MODIFIED", "zz")), null, "blocked"],
    ["mod conflict", overview({ buildPending: true }, { conflicts: [{ pak: "Other_P.pak", kind: "catalog", detail: "" }] }), null, "blocked"],
    ["no ffmpeg", overview({ ffmpeg: false, buildPending: true }), null, "blocked"],
    ["no songs", overview({ songs: [], lastBuild: null }, mod("NOT_INSTALLED")), "mods", "todo"],
  ] as const)("%s", (_name, d, action, tone) => {
    const n = nextStep(d);
    expect([n.action, n.tone]).toEqual([action, tone]);
    expect(n.title && n.text).toBeTruthy();
    if (n.action) expect(whyNot(d, n.action)).toBe(""); // the suggested button really works
  });
  it("says why a button is off", () => {
    expect(whyNot(overview({}, { running: true }), "install")).toMatch(/close Maestro/);
    expect(whyNot(overview({}, null), "rebuild")).toMatch(/find the game/);
    expect(whyNot(overview({}, { compat: "INCOMPATIBLE_BUILD" }), "install")).toMatch(/not supported/);
    expect(whyNot(overview({}, mod("FOREIGN")), "install")).toMatch(/another mod/);
    expect(whyNot(overview({}, mod("MODIFIED")), "remove")).toMatch(/not ours/);
    expect(whyNot(overview({}, { conflicts: [{ pak: "Other_P.pak", kind: "catalog", detail: "" }] }), "install")).toMatch(/Other_P/);
    expect(whyNot(overview({}, { conflicts: [{ pak: "Odd.pak", kind: "unreadable", detail: "" }] }), "install")).toBe("");
    expect(whyNot(overview(), "restore")).toMatch(/no earlier version/);
  });
});
