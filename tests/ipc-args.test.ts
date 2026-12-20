import { describe, expect, it } from "vitest";
import * as arg from "../src/core/ipc-args";
import { newProject } from "../src/core/project";

describe("IPC argument checks", () => {
  it("accepts well-formed values", () => {
    expect(arg.songId("my-song")).toBe("my-song");
    expect(arg.oneOf("noaudio", "variant", ["full", "noaudio"] as const)).toBe("noaudio");
    expect(arg.bool(false, "x")).toBe(false);
    expect(arg.optStr(null, "p")).toBeNull();
    expect(arg.project(newProject()).formatVersion).toBe(1);
    expect(arg.indexUrl("  https://example.com/index.json ")).toBe("https://example.com/index.json");
    expect(arg.indexUrl("")).toBe("");
    expect(arg.gameOptions({ autoRebuild: true, orchestraMode: "copy" })).toEqual({ autoRebuild: true, orchestraMode: "copy" });
  });
  it("rejects what a compromised or buggy renderer could send", () => {
    expect(() => arg.songId("../../Windows")).toThrow(arg.IpcArgError);
    expect(() => arg.songId(42)).toThrow(arg.IpcArgError);
    expect(() => arg.oneOf("all", "variant", ["full", "noaudio"] as const)).toThrow(arg.IpcArgError);
    expect(() => arg.bool("true", "x")).toThrow(arg.IpcArgError);
    expect(() => arg.str("x".repeat(5000), "p")).toThrow(arg.IpcArgError);
    expect(() => arg.project({ hello: 1 })).toThrow(arg.IpcArgError);
    expect(() => arg.project(null)).toThrow(arg.IpcArgError);
    expect(() => arg.indexUrl("http://example.com/index.json")).toThrow(/https/);
    expect(() => arg.indexUrl("file:///C:/Windows/win.ini")).toThrow(arg.IpcArgError);
  });
  it("lets game:setOptions change only its two options, never folders", () => {
    expect(() => arg.gameOptions({ songsRoot: "C:\\Windows" })).toThrow(/unknown option songsRoot/);
    expect(() => arg.gameOptions({ autoRebuild: true, gameRoot: "D:\\" })).toThrow(/gameRoot/);
    expect(() => arg.gameOptions({ orchestraMode: "loud" })).toThrow(arg.IpcArgError);
  });
});
