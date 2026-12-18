import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../tests/helpers";
import { pakPathHash } from "../src/pak/hashes";
import { parsePackage, serializePackage, type PackageModel } from "../src/pak/package";
import { readPakFile, readPakIndex } from "../src/pak/reader";
import { buildPak } from "../src/pak/writer";
import { PACKAGE_TAG } from "../src/pak/uasset";

describe("pak writer (v11)", () => {
  it("round-trips through the reader that was verified on the game's paks", () => {
    const files = [
      { path: "Maestro/Content/Mods/MCS/a/Score_a_Easy.uasset", data: Buffer.from("uasset-bytes") },
      { path: "Maestro/Content/Mods/MCS/a/Score_a_Easy.uexp", data: Buffer.alloc(70000, 7) },
      { path: "Maestro/Content/LEVEL/Teatro/DA_Tracks.uasset", data: Buffer.from([1, 2, 3]) },
    ];
    const p = join(tempDir("mcs-pak-"), "MaestroCustomSongs_P.pak");
    writeFileSync(p, buildPak(files, { pakFileName: "MaestroCustomSongs_P.pak" }));
    const idx = readPakIndex(p);
    expect(idx.footer.version).toBe(11);
    expect(idx.footer.encryptedIndex).toBe(false);
    expect(idx.mountPoint).toBe("../../../");
    expect(idx.hasPathHashIndex && idx.hasFullDirectoryIndex).toBe(true);
    expect(idx.entries.map((e) => e.path).sort()).toEqual(files.map((f) => f.path).sort());
    for (const f of files) expect(readPakFile(idx, idx.entries.find((e) => e.path === f.path)!).equals(f.data)).toBe(true);
    expect(idx.entries.every((e) => e.compressionMethod === "None" && !e.encrypted)).toBe(true);
  });

  it("path-hash index covers every file with the pak's seed", async () => {
    const files = [{ path: "Maestro/Content/X.uasset", data: Buffer.from("x") }];
    const buf = buildPak(files, { pakFileName: "t.pak" });
    const p = join(tempDir("mcs-pak-"), "t.pak");
    writeFileSync(p, buf);
    const idx = readPakIndex(p);
    // the hash for the path is present in the PHI blob
    const h = pakPathHash("Maestro/Content/X.uasset", idx.pathHashSeed);
    const le = Buffer.alloc(8); le.writeBigUInt64LE(h);
    expect(buf.indexOf(le)).toBeGreaterThan(0);
  });

  it("refuses unsafe and duplicate paths", () => {
    expect(() => buildPak([{ path: "../evil.uasset", data: Buffer.alloc(1) }])).toThrow(/unsafe/);
    expect(() => buildPak([{ path: "/abs.uasset", data: Buffer.alloc(1) }])).toThrow(/unsafe/);
    expect(() => buildPak([{ path: "A/b.uasset", data: Buffer.alloc(1) }, { path: "a/B.uasset", data: Buffer.alloc(1) }])).toThrow(/duplicate/);
  });
});

/** A minimal synthetic cooked package (no game data) to exercise the package writer. */
function syntheticPackage(): { uasset: Buffer; uexp: Buffer } {
  const model: PackageModel = {
    summary: {
      tag: PACKAGE_TAG, legacyFileVersion: -7, legacyUE3Version: 864, fileVersionUE4: 0, fileVersionLicenseeUE4: 0, customVersions: [],
      totalHeaderSize: 0, folderName: "None", packageFlags: 0x80000000, nameCount: 0, nameOffset: 0, gatherableTextDataCount: 0, gatherableTextDataOffset: 0,
      exportCount: 0, exportOffset: 0, importCount: 0, importOffset: 0, dependsOffset: 0, softPackageReferencesCount: 0, softPackageReferencesOffset: 0,
      searchableNamesOffset: 0, thumbnailTableOffset: 0, guid: "00".repeat(16), generations: [{ exportCount: 0, nameCount: 0 }],
      savedByEngineVersion: { major: 0, minor: 0, patch: 0, changelist: 0, branch: "" }, compatibleWithEngineVersion: { major: 0, minor: 0, patch: 0, changelist: 0, branch: "" },
      compressionFlags: 0, compressedChunksCount: 0, packageSource: 0, additionalPackagesToCook: [], assetRegistryDataOffset: 0, bulkDataStartOffset: 0n,
      worldTileInfoDataOffset: 0, chunkIds: [], preloadDependencyCount: 0, preloadDependencyOffset: 0, summarySize: 0,
    },
    names: ["/Game/Test/Pkg", "/Script/Test", "Pkg", "Class", "Package", "TestAsset", "Default__TestAsset"],
    imports: [
      { classPackage: "/Script/CoreUObject", className: "Package", outerIndex: 0, objectName: "/Script/Test" },
      { classPackage: "/Script/CoreUObject", className: "Class", outerIndex: -1, objectName: "TestAsset" },
    ],
    exports: [{
      classIndex: -2, superIndex: 0, templateIndex: 0, outerIndex: 0, objectName: "Pkg", objectFlags: 1, forcedExport: 0, notForClient: 0, notForServer: 0,
      packageGuid: Buffer.alloc(16), packageFlags: 0, notAlwaysLoadedForEditorGame: 0, isAsset: 1, dependencyCounts: [0, 0, 0, 0, 0],
      data: {
        properties: [
          { name: "Beats", type: "ArrayProperty", arrayIndex: 0, value: { kind: "array", innerType: "FloatProperty", items: [0, 0.5, 1].map((v) => ({ kind: "float" as const, value: v })) } },
          { name: "Title", type: "TextProperty", arrayIndex: 0, value: { kind: "text", text: { history: "none", flags: 2, invariant: "Łódź ♫" } } },
          { name: "ScoreBeats", type: "ArrayProperty", arrayIndex: 0, value: { kind: "array", innerType: "StructProperty", innerStruct: "ScoreBeat", items: [{ kind: "struct", structName: "ScoreBeat", fields: [
            { name: "BeatIndex", type: "IntProperty", arrayIndex: 0, value: { kind: "int", value: 4 } },
            { name: "Tokens", type: "ArrayProperty", arrayIndex: 0, value: { kind: "array", innerType: "ByteProperty", items: [{ kind: "byte", value: 1 }] } },
            { name: "TokenType", type: "ByteProperty", arrayIndex: 0, value: { kind: "byte", value: 0 } },
          ] }] } },
          { name: "bFlag", type: "BoolProperty", arrayIndex: 0, value: { kind: "bool", value: true } },
          { name: "Sound", type: "SoftObjectProperty", arrayIndex: 0, value: { kind: "softObject", assetPath: "/Game/Test/Cue.Cue", subPath: "" } },
        ],
        tail: Buffer.alloc(4),
      },
    }],
    headerTail: Buffer.from("00000000" + "00000000" + "feffffff", "hex"),
    headerTailOffsets: { depends: 0, assetRegistry: 4, preload: 8 },
  };
  model.summary.preloadDependencyCount = 1;
  return serializePackage(model);
}

describe("package writer (synthetic, no game data)", () => {
  it("writes a package that parses back to the same properties and re-serializes byte-identically", () => {
    const a = syntheticPackage();
    const m = parsePackage(a.uasset, a.uexp);
    expect(m.names).toContain("Łódź ♫".length ? "Beats" : "");
    const d = m.exports[0]!.data;
    expect("properties" in d).toBe(true);
    if ("properties" in d) {
      expect(d.properties.map((p) => p.name)).toEqual(["Beats", "Title", "ScoreBeats", "bFlag", "Sound"]);
      const title = d.properties[1]!.value;
      expect(title.kind === "text" && title.text.history === "none" && title.text.invariant).toBe("Łódź ♫");
    }
    const b = serializePackage(m);
    expect(b.uasset.equals(a.uasset)).toBe(true);
    expect(b.uexp.equals(a.uexp)).toBe(true);
    expect(m.summary.totalHeaderSize).toBe(a.uasset.length);
    expect(Number(m.summary.bulkDataStartOffset)).toBe(a.uasset.length + a.uexp.length - 4);
  });
});
