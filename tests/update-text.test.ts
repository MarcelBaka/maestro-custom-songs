import { describe, expect, it } from "vitest";
import { updateProblem, updateView } from "../src/core/update-text";
import type { UpdateStatus } from "../src/shared/api";

const RAW = "ENOENT: no such file or directory, open 'C:\\Users\\someone\\Documents\\maestro-custom-songs\\release\\Maestro Custom Songs\\resources\\app-update.yml'";

describe("update corner", () => {
  it("never shows paths, codes or stack traces", () => {
    for (const raw of [RAW, "net::ERR_INTERNET_DISCONNECTED", "HttpError: 404 Not Found\n    at createHttpError (C:\\x\\y.js:1:1)", "sha512 checksum mismatch, expected AbC", "Cannot read properties of undefined (reading 'x')"]) {
      const text = updateProblem(raw);
      expect(text).not.toMatch(/[\\/]|ENOENT|Error|undefined|\n/);
      expect(text.length).toBeLessThan(90);
    }
    expect(updateProblem(RAW)).toMatch(/cannot update itself/);
    expect(updateProblem("net::ERR_INTERNET_DISCONNECTED")).toMatch(/no connection/);
  });
  it("keeps the header line short in every state, with the reason beside it", () => {
    const states: UpdateStatus["state"][] = ["unsupported", "idle", "checking", "current", "available", "downloading", "ready", "error"];
    for (const state of states) {
      const v = updateView({ state, version: "10.20.30", latest: "10.20.31", percent: 100, error: "x".repeat(500) });
      expect(v.text.length).toBeLessThanOrEqual(36);
      expect(!!v.button).toBe(!!v.action);
    }
    expect(updateView({ state: "error", version: "0.4.0", error: updateProblem(RAW) }).detail).toMatch(/installer from GitHub/);
    expect(updateView({ state: "unsupported", version: "0.4.0" }).button).toBe("");
  });
});
