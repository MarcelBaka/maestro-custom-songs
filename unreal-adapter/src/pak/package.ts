/**
 * Full model of a cooked UE 4.27 package with tagged properties: parse it, change it, write it back
 * with every offset recomputed. Round-trip (parse → write) must reproduce the original bytes exactly;
 * that is the test that proves the layout before any generated asset is trusted.
 */
import { nameHashes } from "./hashes";
import { PropertyReader, type Property, type PropValue, type TextValue } from "./properties";
import { Cursor, EMPTY_WITH_NUL, PakError } from "./reader";
import { PACKAGE_TAG, parseSummary, type EngineVersion, type ObjectImport, type PackageSummary } from "./uasset";

export interface ExportEntry {
  classIndex: number;
  superIndex: number;
  templateIndex: number;
  outerIndex: number;
  objectName: string;
  objectFlags: number;
  forcedExport: number;
  notForClient: number;
  notForServer: number;
  packageGuid: Buffer;
  packageFlags: number;
  notAlwaysLoadedForEditorGame: number;
  isAsset: number;
  dependencyCounts: [number, number, number, number, number];
  /** Tagged properties followed by native bytes, or raw bytes when properties could not be parsed. */
  data: { properties: Property[]; tail: Buffer } | { raw: Buffer };
}

export interface PackageModel {
  summary: PackageSummary;
  names: string[];
  imports: ObjectImport[];
  exports: ExportEntry[];
  /** Bytes between the end of the export map and TotalHeaderSize (depends, asset registry, preload deps). */
  headerTail: Buffer;
  headerTailOffsets: { depends: number; assetRegistry: number; preload: number };
}

// ------------------------------------------------------------------ parse

function readFName(c: Cursor, names: string[]): string {
  const i = c.i32();
  const n = c.i32();
  const base = names[i];
  if (base === undefined) throw new PakError("CORRUPT", `name index ${i} out of range`);
  return n > 0 ? `${base}_${n - 1}` : base;
}

export function parsePackage(uasset: Buffer, uexp: Buffer): PackageModel {
  const summary = parseSummary(uasset);
  if (summary.gatherableTextDataCount !== 0 || summary.softPackageReferencesCount !== 0 || summary.searchableNamesOffset !== 0 || summary.thumbnailTableOffset !== 0 || summary.worldTileInfoDataOffset !== 0) {
    throw new PakError("UNSUPPORTED_VERSION", "package uses header sections this writer does not relocate");
  }
  const names: string[] = [];
  const nc = new Cursor(uasset);
  nc.pos = summary.nameOffset;
  for (let i = 0; i < summary.nameCount; i++) {
    names.push(nc.fstring());
    nc.u16(); nc.u16();
  }
  const imports: ObjectImport[] = [];
  const ic = new Cursor(uasset);
  ic.pos = summary.importOffset;
  for (let i = 0; i < summary.importCount; i++) {
    imports.push({ classPackage: readFName(ic, names), className: readFName(ic, names), outerIndex: ic.i32(), objectName: readFName(ic, names) });
  }
  const reader = new PropertyReader(names);
  const exports: ExportEntry[] = [];
  const ec = new Cursor(uasset);
  ec.pos = summary.exportOffset;
  const offsets: Array<{ offset: number; size: number }> = [];
  for (let i = 0; i < summary.exportCount; i++) {
    const classIndex = ec.i32(), superIndex = ec.i32(), templateIndex = ec.i32(), outerIndex = ec.i32();
    const objectName = readFName(ec, names);
    const objectFlags = ec.u32();
    const serialSize = Number(ec.i64());
    const serialOffset = Number(ec.i64());
    const forcedExport = ec.i32(), notForClient = ec.i32(), notForServer = ec.i32();
    const packageGuid = Buffer.from(ec.bytes(16));
    const packageFlags = ec.u32();
    const notAlwaysLoadedForEditorGame = ec.i32();
    const isAsset = ec.i32();
    const dependencyCounts = [ec.i32(), ec.i32(), ec.i32(), ec.i32(), ec.i32()] as ExportEntry["dependencyCounts"];
    offsets.push({ offset: serialOffset, size: serialSize });
    const start = serialOffset - summary.totalHeaderSize;
    const blob = uexp.subarray(start, start + serialSize);
    let data: ExportEntry["data"];
    try {
      const c = new Cursor(Buffer.from(blob));
      const properties = reader.readProperties(c);
      data = { properties, tail: Buffer.from(blob.subarray(c.pos)) };
    } catch {
      data = { raw: Buffer.from(blob) };
    }
    exports.push({ classIndex, superIndex, templateIndex, outerIndex, objectName, objectFlags, forcedExport, notForClient, notForServer, packageGuid, packageFlags, notAlwaysLoadedForEditorGame, isAsset, dependencyCounts, data });
  }
  // exports must be laid out back to back in .uexp, in map order
  let expect = summary.totalHeaderSize;
  for (const o of offsets) {
    if (o.offset !== expect) throw new PakError("UNSUPPORTED_VERSION", "exports are not contiguous in .uexp");
    expect += o.size;
  }
  if (uexp.length !== expect - summary.totalHeaderSize + 4 || uexp.readUInt32LE(uexp.length - 4) !== PACKAGE_TAG) {
    throw new PakError("UNSUPPORTED_VERSION", ".uexp has data after the exports (bulk data?)");
  }
  const exportEnd = summary.exportOffset + summary.exportCount * 104;
  return {
    summary,
    names,
    imports,
    exports,
    headerTail: Buffer.from(uasset.subarray(exportEnd, summary.totalHeaderSize)),
    headerTailOffsets: { depends: summary.dependsOffset - exportEnd, assetRegistry: summary.assetRegistryDataOffset - exportEnd, preload: summary.preloadDependencyOffset - exportEnd },
  };
}

// ------------------------------------------------------------------ write

export class Writer {
  private chunks: Buffer[] = [];
  length = 0;
  private push(b: Buffer) { this.chunks.push(b); this.length += b.length; }
  u8(v: number) { const b = Buffer.alloc(1); b.writeUInt8(v); this.push(b); }
  u16(v: number) { const b = Buffer.alloc(2); b.writeUInt16LE(v); this.push(b); }
  u32(v: number) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); this.push(b); }
  i32(v: number) { const b = Buffer.alloc(4); b.writeInt32LE(v); this.push(b); }
  i64(v: bigint | number) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); this.push(b); }
  u64(v: bigint) { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); this.push(b); }
  f32(v: number) { const b = Buffer.alloc(4); b.writeFloatLE(v); this.push(b); }
  f64(v: number) { const b = Buffer.alloc(8); b.writeDoubleLE(v); this.push(b); }
  bytes(b: Uint8Array) { this.push(Buffer.from(b)); }
  fstring(s: string) {
    if (s === "") { this.i32(0); return; }
    if (s === EMPTY_WITH_NUL) { this.i32(1); this.u8(0); return; }
    // eslint-disable-next-line no-control-regex
    if (/^[\x00-\x7f]*$/.test(s)) {
      this.i32(s.length + 1);
      this.push(Buffer.from(s + "\0", "latin1"));
    } else {
      this.i32(-(s.length + 1));
      this.push(Buffer.from(s + "\0", "utf16le"));
    }
  }
  toBuffer() { return Buffer.concat(this.chunks, this.length); }
}

/** Name map that keeps the original order and appends new names at the end. */
export class NameMap {
  private readonly index = new Map<string, number>();
  constructor(readonly names: string[]) {
    names.forEach((n, i) => { if (!this.index.has(n)) this.index.set(n, i); });
  }
  /** FName "Base_N" is stored as (Base, N+1) when Base exists and the suffix has no leading zero. */
  ref(full: string): [number, number] {
    const m = /^(.*)_(0|[1-9][0-9]*)$/.exec(full);
    if (!this.index.has(full) && m && this.index.has(m[1]!)) return [this.index.get(m[1]!)!, Number(m[2]) + 1];
    if (!this.index.has(full)) {
      this.index.set(full, this.names.length);
      this.names.push(full);
    }
    return [this.index.get(full)!, 0];
  }
  write(w: Writer, full: string) {
    const [i, n] = this.ref(full);
    w.i32(i);
    w.i32(n);
  }
}

const ZERO_GUID = Buffer.alloc(16);

export class PropertyWriter {
  constructor(private readonly names: NameMap) {}

  writeProperties(w: Writer, props: Property[]) {
    for (const p of props) this.writeProperty(w, p);
    this.names.write(w, "None");
  }

  private writeProperty(w: Writer, p: Property) {
    const body = new Writer();
    const tag = this.tagExtras(p);
    this.writeValue(body, p.type, p.value, p.name);
    this.names.write(w, p.name);
    this.names.write(w, p.type);
    w.i32(p.type === "BoolProperty" ? 0 : body.length);
    w.i32(p.arrayIndex);
    tag(w);
    w.u8(0); // no property guid
    w.bytes(body.toBuffer());
  }

  private tagExtras(p: Property): (w: Writer) => void {
    const v = p.value;
    switch (p.type) {
      case "StructProperty":
        return (w) => { this.names.write(w, v.kind === "struct" ? v.structName : (v as { type: string }).type.replace(/^Struct:/, "")); w.bytes(ZERO_GUID); };
      case "BoolProperty":
        return (w) => w.u8(v.kind === "bool" && v.value ? 1 : 0);
      case "ByteProperty":
      case "EnumProperty":
        return (w) => this.names.write(w, v.kind === "enum" ? v.enumType ?? v.value.split("::")[0]! : "None");
      case "ArrayProperty":
        return (w) => this.names.write(w, v.kind === "array" ? v.innerType : "None");
      case "SetProperty":
        return (w) => this.names.write(w, v.kind === "raw" && v.tagTypes?.[0] ? v.tagTypes[0] : "None");
      case "MapProperty":
        return (w) => {
          const [k, val] = v.kind === "map" ? [v.keyType, v.valueType] : v.kind === "raw" && v.tagTypes ? [v.tagTypes[0]!, v.tagTypes[1]!] : ["None", "None"];
          this.names.write(w, k);
          this.names.write(w, val);
        };
      default:
        return () => {};
    }
  }

  private writeValue(w: Writer, type: string, v: PropValue, propName = "None") {
    switch (v.kind) {
      case "int": if (type === "UInt32Property") w.u32(v.value); else w.i32(v.value); return;
      case "int64": w.i64(v.value); return;
      case "float": w.f32(v.value); return;
      case "double": w.f64(v.value); return;
      case "bool": return;
      case "byte": w.u8(v.value); return;
      case "enum": case "name": this.names.write(w, v.value); return;
      case "str": w.fstring(v.value); return;
      case "object": w.i32(v.value); return;
      case "softObject": this.names.write(w, v.assetPath); w.fstring(v.subPath); return;
      case "text": this.writeText(w, v.text); return;
      case "struct": this.writeProperties(w, v.fields); return;
      case "raw": w.bytes(v.bytes); return;
      case "array": this.writeArray(w, v, propName); return;
      case "map":
        w.i32(0); // keys to remove
        w.i32(v.entries.length);
        for (const [k, val] of v.entries) { this.writeValue(w, v.keyType, k); this.writeValue(w, v.valueType, val); }
        return;
    }
  }

  private writeText(w: Writer, t: TextValue) {
    w.u32(t.flags);
    switch (t.history) {
      case "none":
        w.u8(0xff);
        w.u32(t.invariant !== undefined ? 1 : 0);
        if (t.invariant !== undefined) w.fstring(t.invariant);
        return;
      case "base":
        w.u8(0); w.fstring(t.namespace); w.fstring(t.key); w.fstring(t.source);
        return;
      case "stringTable":
        w.u8(11); this.names.write(w, t.table); w.fstring(t.key);
        return;
      case "other":
        w.u8(t.historyType & 0xff); w.bytes(t.bytes);
        return;
    }
  }

  private writeArray(w: Writer, v: Extract<PropValue, { kind: "array" }>, propName: string) {
    w.i32(v.items.length);
    if (v.innerType === "StructProperty") {
      const inner = new Writer();
      for (const it of v.items) {
        if (it.kind === "struct") this.writeProperties(inner, it.fields);
        else if (it.kind === "raw") inner.bytes(it.bytes);
        else throw new PakError("CORRUPT", "struct array item is not a struct");
      }
      this.names.write(w, v.innerTagName ?? propName); // UE writes the array property's name here
      this.names.write(w, "StructProperty");
      w.i32(inner.length);
      w.i32(0);
      this.names.write(w, v.innerStruct ?? "None");
      w.bytes(ZERO_GUID);
      w.u8(0);
      w.bytes(inner.toBuffer());
      return;
    }
    for (const it of v.items) {
      if (it.kind === "bool") w.u8(it.value ? 1 : 0);
      else this.writeValue(w, v.innerType, it);
    }
  }

}

function writeEngineVersion(w: Writer, v: EngineVersion) {
  w.u16(v.major); w.u16(v.minor); w.u16(v.patch); w.u32(v.changelist); w.fstring(v.branch);
}

function writeSummary(w: Writer, s: PackageSummary) {
  w.u32(s.tag); w.i32(s.legacyFileVersion); w.i32(s.legacyUE3Version); w.i32(s.fileVersionUE4); w.i32(s.fileVersionLicenseeUE4);
  w.i32(s.customVersions.length);
  for (const cv of s.customVersions) { w.bytes(Buffer.from(cv.guid, "hex")); w.i32(cv.version); }
  w.i32(s.totalHeaderSize); w.fstring(s.folderName); w.u32(s.packageFlags); w.i32(s.nameCount); w.i32(s.nameOffset);
  w.i32(s.gatherableTextDataCount); w.i32(s.gatherableTextDataOffset);
  w.i32(s.exportCount); w.i32(s.exportOffset); w.i32(s.importCount); w.i32(s.importOffset); w.i32(s.dependsOffset);
  w.i32(s.softPackageReferencesCount); w.i32(s.softPackageReferencesOffset); w.i32(s.searchableNamesOffset); w.i32(s.thumbnailTableOffset);
  w.bytes(Buffer.from(s.guid, "hex"));
  w.i32(s.generations.length);
  for (const g of s.generations) { w.i32(g.exportCount); w.i32(g.nameCount); }
  writeEngineVersion(w, s.savedByEngineVersion); writeEngineVersion(w, s.compatibleWithEngineVersion);
  w.u32(s.compressionFlags); w.i32(0); w.u32(s.packageSource);
  w.i32(s.additionalPackagesToCook.length);
  for (const a of s.additionalPackagesToCook) w.fstring(a);
  w.i32(s.assetRegistryDataOffset); w.i64(s.bulkDataStartOffset); w.i32(s.worldTileInfoDataOffset);
  w.i32(s.chunkIds.length);
  for (const c of s.chunkIds) w.i32(c);
  w.i32(s.preloadDependencyCount); w.i32(s.preloadDependencyOffset);
}

export interface SerializedPackage {
  uasset: Buffer;
  uexp: Buffer;
  /** Absolute (uasset+uexp) offset where each export's data starts. */
  exportOffsets: number[];
}

/**
 * Writes the package. `patchExport` may rewrite an export's bytes once its absolute offset is known
 * (SoundWave inline bulk data records its own file offset).
 */
export function serializePackage(model: PackageModel, patchExport?: (index: number, data: Buffer, absoluteOffset: number) => Buffer): SerializedPackage {
  const names = new NameMap([...model.names]);
  const pw = new PropertyWriter(names);
  // 1. export data (may add names)
  const blobs = model.exports.map((e) => {
    if ("raw" in e.data) return e.data.raw;
    const w = new Writer();
    pw.writeProperties(w, e.data.properties);
    w.bytes(e.data.tail);
    return w.toBuffer();
  });
  // names referenced by imports/exports
  for (const imp of model.imports) { names.ref(imp.classPackage); names.ref(imp.className); names.ref(imp.objectName); }
  for (const e of model.exports) names.ref(e.objectName);

  // 2. header layout
  const s: PackageSummary = { ...model.summary, generations: model.summary.generations.map((g) => ({ ...g })) };
  const probe = new Writer();
  writeSummary(probe, s);
  const summarySize = probe.length;
  const nameW = new Writer();
  for (const n of names.names) {
    nameW.fstring(n);
    const [a, b] = nameHashes(n);
    nameW.u16(a); nameW.u16(b);
  }
  const importW = new Writer();
  for (const imp of model.imports) {
    names.write(importW, imp.classPackage); names.write(importW, imp.className); importW.i32(imp.outerIndex); names.write(importW, imp.objectName);
  }
  s.nameCount = names.names.length;
  s.nameOffset = summarySize;
  s.importCount = model.imports.length;
  s.importOffset = s.nameOffset + nameW.length;
  s.exportCount = model.exports.length;
  s.exportOffset = s.importOffset + importW.length;
  const exportEnd = s.exportOffset + 104 * model.exports.length;
  s.dependsOffset = exportEnd + model.headerTailOffsets.depends;
  s.assetRegistryDataOffset = exportEnd + model.headerTailOffsets.assetRegistry;
  s.preloadDependencyOffset = exportEnd + model.headerTailOffsets.preload;
  s.totalHeaderSize = exportEnd + model.headerTail.length;
  if (s.generations.length) s.generations[s.generations.length - 1] = { exportCount: s.exportCount, nameCount: s.nameCount };

  // 3. place exports, let callers patch absolute offsets
  const exportOffsets: number[] = [];
  let pos = s.totalHeaderSize;
  const finalBlobs = blobs.map((b, i) => {
    exportOffsets.push(pos);
    const out = patchExport ? patchExport(i, b, pos) : b;
    if (out.length !== b.length) throw new PakError("CORRUPT", "patchExport must not change the size");
    pos += out.length;
    return out;
  });
  s.bulkDataStartOffset = BigInt(pos);

  const exportW = new Writer();
  model.exports.forEach((e, i) => {
    exportW.i32(e.classIndex); exportW.i32(e.superIndex); exportW.i32(e.templateIndex); exportW.i32(e.outerIndex);
    names.write(exportW, e.objectName);
    exportW.u32(e.objectFlags);
    exportW.i64(finalBlobs[i]!.length);
    exportW.i64(exportOffsets[i]!);
    exportW.i32(e.forcedExport); exportW.i32(e.notForClient); exportW.i32(e.notForServer);
    exportW.bytes(e.packageGuid);
    exportW.u32(e.packageFlags);
    exportW.i32(e.notAlwaysLoadedForEditorGame);
    exportW.i32(e.isAsset);
    for (const d of e.dependencyCounts) exportW.i32(d);
  });

  const out = new Writer();
  writeSummary(out, s);
  if (out.length !== summarySize) throw new PakError("CORRUPT", "summary size changed");
  out.bytes(nameW.toBuffer());
  out.bytes(importW.toBuffer());
  out.bytes(exportW.toBuffer());
  out.bytes(model.headerTail);
  const uasset = out.toBuffer();
  if (uasset.length !== s.totalHeaderSize) throw new PakError("CORRUPT", "header size mismatch");
  const tag = Buffer.alloc(4);
  tag.writeUInt32LE(PACKAGE_TAG);
  return { uasset, uexp: Buffer.concat([...finalBlobs, tag]), exportOffsets };
}
