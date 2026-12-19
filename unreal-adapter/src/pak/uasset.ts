/**
 * Read-only parser for the header of cooked UE 4.27 packages (.uasset): summary, name map,
 * imports and exports. Property data (.uexp) is not interpreted here.
 */
import { Cursor, PakError } from "./reader";

export const PACKAGE_TAG = 0x9e2a83c1;
export const PKG_UNVERSIONED_PROPERTIES = 0x00002000;
export const PKG_FILTER_EDITOR_ONLY = 0x80000000;

export interface FName {
  name: string;
  number: number;
}

export interface ObjectImport {
  classPackage: string;
  className: string;
  outerIndex: number;
  objectName: string;
}

export interface ObjectExport {
  classIndex: number;
  superIndex: number;
  templateIndex: number;
  outerIndex: number;
  objectName: string;
  objectFlags: number;
  serialSize: bigint;
  serialOffset: bigint;
  isAsset: boolean;
}

export interface EngineVersion {
  major: number;
  minor: number;
  patch: number;
  changelist: number;
  branch: string;
}

/** Every summary field, so the header can be rewritten with relocated offsets. */
export interface PackageSummary {
  tag: number;
  legacyFileVersion: number;
  legacyUE3Version: number;
  fileVersionUE4: number;
  fileVersionLicenseeUE4: number;
  customVersions: Array<{ guid: string; version: number }>;
  totalHeaderSize: number;
  folderName: string;
  packageFlags: number;
  nameCount: number;
  nameOffset: number;
  gatherableTextDataCount: number;
  gatherableTextDataOffset: number;
  exportCount: number;
  exportOffset: number;
  importCount: number;
  importOffset: number;
  dependsOffset: number;
  softPackageReferencesCount: number;
  softPackageReferencesOffset: number;
  searchableNamesOffset: number;
  thumbnailTableOffset: number;
  guid: string;
  generations: Array<{ exportCount: number; nameCount: number }>;
  savedByEngineVersion: EngineVersion;
  compatibleWithEngineVersion: EngineVersion;
  compressionFlags: number;
  compressedChunksCount: number;
  packageSource: number;
  additionalPackagesToCook: string[];
  assetRegistryDataOffset: number;
  bulkDataStartOffset: bigint;
  worldTileInfoDataOffset: number;
  chunkIds: number[];
  preloadDependencyCount: number;
  preloadDependencyOffset: number;
  /** Byte length of the serialized summary (where the name map usually starts). */
  summarySize: number;
}

export interface PackageHeader {
  summary: PackageSummary;
  legacyFileVersion: number;
  fileVersionUE4: number;
  fileVersionLicenseeUE4: number;
  customVersions: Array<{ guid: string; version: number }>;
  totalHeaderSize: number;
  packageFlags: number;
  unversionedProperties: boolean;
  names: string[];
  imports: ObjectImport[];
  exports: ObjectExport[];
}

function fname(c: Cursor, names: string[]): string {
  const i = c.i32();
  const n = c.i32();
  const base = names[i];
  if (base === undefined) throw new PakError("CORRUPT", `name index ${i} out of range`);
  return n > 0 ? `${base}_${n - 1}` : base;
}

/** Resolves a package index (import < 0, export > 0) to "Class'Name'" for reports. */
export function describeIndex(h: PackageHeader, index: number): string {
  if (index < 0) {
    const imp = h.imports[-index - 1];
    return imp ? `${imp.className}'${imp.objectName}'` : `import#${-index}`;
  }
  if (index > 0) {
    const exp = h.exports[index - 1];
    return exp ? `export'${exp.objectName}'` : `export#${index}`;
  }
  return "null";
}

/** Full path of an import, walking its outer chain (e.g. /Script/MaestroMeta.TrackAsset). */
export function importPath(h: PackageHeader, index: number): string {
  const parts: string[] = [];
  let i = index;
  let guard = 0;
  while (i < 0 && guard++ < 32) {
    const imp = h.imports[-i - 1];
    if (!imp) break;
    parts.unshift(imp.objectName);
    i = imp.outerIndex;
  }
  return parts.length > 1 ? `${parts[0]}.${parts.slice(1).join(":")}` : parts[0] ?? "";
}

function engineVersion(c: Cursor): EngineVersion {
  return { major: c.u16(), minor: c.u16(), patch: c.u16(), changelist: c.u32(), branch: c.fstring() };
}

export function parseSummary(buf: Buffer): PackageSummary {
  const c = new Cursor(buf);
  const tag = c.u32();
  if (tag !== PACKAGE_TAG) throw new PakError("CORRUPT", "not a UE package (bad tag)");
  const legacyFileVersion = c.i32();
  if (legacyFileVersion !== -7) throw new PakError("UNSUPPORTED_VERSION", `legacy file version ${legacyFileVersion} (expected -7 for UE 4.27)`);
  const legacyUE3Version = c.i32();
  const fileVersionUE4 = c.i32();
  const fileVersionLicenseeUE4 = c.i32();
  const cvCount = c.i32();
  const customVersions: PackageSummary["customVersions"] = [];
  for (let i = 0; i < cvCount; i++) customVersions.push({ guid: c.bytes(16).toString("hex"), version: c.i32() });
  const totalHeaderSize = c.i32();
  const folderName = c.fstring();
  const packageFlags = c.u32();
  const nameCount = c.i32();
  const nameOffset = c.i32();
  if (!(packageFlags & PKG_FILTER_EDITOR_ONLY)) throw new PakError("UNSUPPORTED_VERSION", "editor (uncooked) packages are not supported");
  const gatherableTextDataCount = c.i32();
  const gatherableTextDataOffset = c.i32();
  const exportCount = c.i32();
  const exportOffset = c.i32();
  const importCount = c.i32();
  const importOffset = c.i32();
  const dependsOffset = c.i32();
  const softPackageReferencesCount = c.i32();
  const softPackageReferencesOffset = c.i32();
  const searchableNamesOffset = c.i32();
  const thumbnailTableOffset = c.i32();
  const guid = c.bytes(16).toString("hex");
  const genCount = c.i32();
  const generations: PackageSummary["generations"] = [];
  for (let i = 0; i < genCount; i++) generations.push({ exportCount: c.i32(), nameCount: c.i32() });
  const savedByEngineVersion = engineVersion(c);
  const compatibleWithEngineVersion = engineVersion(c);
  const compressionFlags = c.u32();
  const compressedChunksCount = c.i32();
  if (compressedChunksCount !== 0) throw new PakError("UNSUPPORTED_VERSION", "package-level compressed chunks are not supported");
  const packageSource = c.u32();
  const addCount = c.i32();
  const additionalPackagesToCook: string[] = [];
  for (let i = 0; i < addCount; i++) additionalPackagesToCook.push(c.fstring());
  const assetRegistryDataOffset = c.i32();
  const bulkDataStartOffset = c.i64();
  const worldTileInfoDataOffset = c.i32();
  const chunkCount = c.i32();
  const chunkIds: number[] = [];
  for (let i = 0; i < chunkCount; i++) chunkIds.push(c.i32());
  const preloadDependencyCount = c.i32();
  const preloadDependencyOffset = c.i32();
  return {
    tag, legacyFileVersion, legacyUE3Version, fileVersionUE4, fileVersionLicenseeUE4, customVersions, totalHeaderSize, folderName, packageFlags,
    nameCount, nameOffset, gatherableTextDataCount, gatherableTextDataOffset, exportCount, exportOffset, importCount, importOffset, dependsOffset,
    softPackageReferencesCount, softPackageReferencesOffset, searchableNamesOffset, thumbnailTableOffset, guid, generations, savedByEngineVersion,
    compatibleWithEngineVersion, compressionFlags, compressedChunksCount, packageSource, additionalPackagesToCook, assetRegistryDataOffset,
    bulkDataStartOffset, worldTileInfoDataOffset, chunkIds, preloadDependencyCount, preloadDependencyOffset, summarySize: c.pos,
  };
}

export function parsePackageHeader(buf: Buffer): PackageHeader {
  const summary = parseSummary(buf);
  const { legacyFileVersion, fileVersionUE4, fileVersionLicenseeUE4, customVersions, totalHeaderSize, packageFlags, nameCount, nameOffset, exportCount, exportOffset, importCount, importOffset } = summary;

  const names: string[] = [];
  const nc = new Cursor(buf);
  nc.pos = nameOffset;
  for (let i = 0; i < nameCount; i++) {
    names.push(nc.fstring());
    nc.u16(); nc.u16(); // hashes
  }

  const imports: ObjectImport[] = [];
  const ic = new Cursor(buf);
  ic.pos = importOffset;
  for (let i = 0; i < importCount; i++) {
    const classPackage = fname(ic, names);
    const className = fname(ic, names);
    const outerIndex = ic.i32();
    const objectName = fname(ic, names);
    imports.push({ classPackage, className, outerIndex, objectName });
  }

  const exports: ObjectExport[] = [];
  const ec = new Cursor(buf);
  ec.pos = exportOffset;
  for (let i = 0; i < exportCount; i++) {
    const classIndex = ec.i32();
    const superIndex = ec.i32();
    const templateIndex = ec.i32();
    const outerIndex = ec.i32();
    const objectName = fname(ec, names);
    const objectFlags = ec.u32();
    const serialSize = ec.i64();
    const serialOffset = ec.i64();
    ec.i32(); ec.i32(); ec.i32(); // forced export, not for client/server
    ec.bytes(16); // package guid
    ec.u32(); // package flags
    ec.i32(); // not always loaded for editor game
    const isAsset = ec.i32() !== 0;
    for (let k = 0; k < 5; k++) ec.i32(); // dependency counts
    exports.push({ classIndex, superIndex, templateIndex, outerIndex, objectName, objectFlags, serialSize, serialOffset, isAsset });
  }

  return {
    summary,
    legacyFileVersion,
    fileVersionUE4,
    fileVersionLicenseeUE4,
    customVersions,
    totalHeaderSize,
    packageFlags,
    unversionedProperties: (packageFlags & PKG_UNVERSIONED_PROPERTIES) !== 0,
    names,
    imports,
    exports,
  };
}
