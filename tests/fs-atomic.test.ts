import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeFileAtomic } from "../src/core/fs-atomic";

describe("writeFileAtomic", () => {
  it("replaces the file and leaves no temporary file behind", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcs-atomic-"));
    const f = join(dir, "sub", "recovery.mcsproj");
    await writeFileAtomic(f, "v1");
    await writeFileAtomic(f, "v2");
    expect(readFileSync(f, "utf8")).toBe("v2");
    expect(readdirSync(join(dir, "sub"))).toEqual(["recovery.mcsproj"]);
  });
  it("keeps the previous content when the replacement cannot be completed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcs-atomic-"));
    const f = join(dir, "project.mcsproj");
    writeFileSync(f, "good");
    // a target that cannot be replaced by a file: the rename fails after the temporary write
    const blocked = join(dir, "blocked");
    mkdirSync(join(blocked, "inner"), { recursive: true });
    await expect(writeFileAtomic(blocked, "new")).rejects.toThrow();
    expect(existsSync(join(blocked, "inner"))).toBe(true);
    expect(readdirSync(dir).filter((n) => n.endsWith(".tmp"))).toEqual([]);
    expect(readFileSync(f, "utf8")).toBe("good");
  });
});
