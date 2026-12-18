/**
 * Describes how the current build wires songs into its menu: catalogs (TrackListAsset), tracks,
 * maps, scores and audio. Output is metadata — class names, field names/types, counts and asset
 * paths — never asset payloads.
 */
import { GameAssets, packageOf } from "./game-assets";
import type { PackageModel } from "./pak/package";
import type { Property, PropValue } from "./pak/properties";

export interface FieldShape {
  name: string;
  type: string;
  detail?: string;
}

export interface CatalogDescription {
  summary: { catalogs: number; tracksInBaseCatalog: number; trackAssets: number; maps: number; scores: number; soundWaves: number; soundCues: number };
  catalogs: Array<{ path: string; class: string; entries: number }>;
  baseCatalog: string;
  baseCatalogEntries: string[];
  shapes: Record<string, { sample: string; fields: FieldShape[]; extra?: Record<string, unknown> }>;
  scoreStats?: { beats: number; numInitialBeatsToSkip: number; tokenValues: number[]; tokenTypes: number[]; tokensPerBeat: number[]; hashSignatureLength: number };
  audio?: { format: string; numChannels?: number; sampleRate?: number; inlineOgg: boolean; cueNodes: string[] };
}

function exportClass(m: PackageModel, i = 0): string {
  const ci = m.exports[i]!.classIndex;
  return ci < 0 ? m.imports[-ci - 1]!.objectName : `export#${ci}`;
}

function props(m: PackageModel, i = 0): Property[] {
  const d = m.exports[i]!.data;
  return "properties" in d ? d.properties : [];
}

function shapeOf(v: PropValue): string | undefined {
  switch (v.kind) {
    case "struct": return v.structName;
    case "array": return `${v.innerStruct ?? v.innerType}[]`;
    case "enum": return v.enumType;
    case "text": return v.text.history;
    default: return undefined;
  }
}

function fields(ps: Property[]): FieldShape[] {
  return ps.map((p) => ({ name: p.name, type: p.type, detail: shapeOf(p.value) }));
}

export const BASE_CATALOG = "/Game/LEVEL/Teatro/DA_Tracks";

export function describeCatalog(pakDir: string): CatalogDescription {
  const g = new GameAssets(pakDir);
  const uassets = g.list((p) => p.endsWith(".uasset"));
  const catalogs = uassets.filter((p) => /\/DA_Tracks[^/]*\.uasset$/.test(p)).map((p) => {
    const pkg = p.replace(/\.uasset$/, "");
    const m = g.loadPackage(pkg);
    const list = props(m).find((x) => x.name === "TrackAssets")?.value;
    return { path: pkg, class: exportClass(m), entries: list?.kind === "array" ? list.items.length : 0 };
  });
  const base = g.loadPackage(BASE_CATALOG);
  const baseList = props(base).find((x) => x.name === "TrackAssets")?.value;
  const baseCatalogEntries = baseList?.kind === "array" ? baseList.items.map((i) => (i.kind === "softObject" ? i.assetPath : "?")) : [];

  const shapes: CatalogDescription["shapes"] = {};
  shapes.TrackListAsset = { sample: BASE_CATALOG, fields: fields(props(base)) };
  const track = baseCatalogEntries.map(packageOf).find((p) => !/MasterClass/.test(p))!;
  const tm = g.loadPackage(track);
  shapes.TrackAsset = { sample: track, fields: fields(props(tm)), extra: { hardReferences: tm.imports.filter((i) => i.className === "MaestroMapAsset").length } };
  const mapImport = tm.imports.find((i) => i.className === "Package" && /\/Map_.*_Easy$/.test(i.objectName));
  let scoreStats: CatalogDescription["scoreStats"];
  let audio: CatalogDescription["audio"];
  if (mapImport) {
    const mm = g.loadPackage(mapImport.objectName);
    shapes.MaestroMapAsset = { sample: mapImport.objectName, fields: fields(props(mm)) };
    const scoreRef = props(mm).find((p) => p.name === "Score")?.value;
    if (scoreRef?.kind === "softObject") {
      const sm = g.loadPackage(packageOf(scoreRef.assetPath));
      const sp = props(sm);
      shapes.ScoreAsset = { sample: packageOf(scoreRef.assetPath), fields: fields(sp) };
      for (const n of ["ScoreBeats", "ScoreDynamics", "ScoreInstruments", "ScoreCues"]) {
        const arr = sp.find((p) => p.name === n)?.value;
        const first = arr?.kind === "array" ? arr.items[0] : undefined;
        if (first?.kind === "struct") shapes[first.structName] = { sample: `${packageOf(scoreRef.assetPath)}:${n}[0]`, fields: fields(first.fields) };
      }
      const beats = sp.find((p) => p.name === "Beats")?.value;
      const sb = sp.find((p) => p.name === "ScoreBeats")?.value;
      const tokenValues = new Set<number>(), tokenTypes = new Set<number>(), perBeat = new Set<number>();
      if (sb?.kind === "array") for (const it of sb.items) if (it.kind === "struct") {
        const tok = it.fields.find((f) => f.name === "Tokens")?.value;
        const tt = it.fields.find((f) => f.name === "TokenType")?.value;
        if (tok?.kind === "array") { perBeat.add(tok.items.length); for (const t of tok.items) if (t.kind === "byte") tokenValues.add(t.value); }
        if (tt?.kind === "byte") tokenTypes.add(tt.value);
      }
      const skip = sp.find((p) => p.name === "NumInitialBeatsToSkip")?.value;
      const hs = sp.find((p) => p.name === "HashSignature")?.value;
      scoreStats = {
        beats: beats?.kind === "array" ? beats.items.length : 0,
        numInitialBeatsToSkip: skip?.kind === "int" ? skip.value : -1,
        tokenValues: [...tokenValues].sort(),
        tokenTypes: [...tokenTypes].sort(),
        tokensPerBeat: [...perBeat].sort(),
        hashSignatureLength: hs?.kind === "str" ? hs.value.length : 0,
      };
      const cueRef = sp.find((p) => p.name === "Sound")?.value;
      if (cueRef?.kind === "softObject") {
        const cm = g.loadPackage(packageOf(cueRef.assetPath));
        shapes.SoundCue = { sample: packageOf(cueRef.assetPath), fields: fields(props(cm)) };
        const waveExport = cm.exports.findIndex((_, i) => exportClass(cm, i) === "SoundNodeWavePlayer");
        const wp = props(cm, waveExport).find((p) => p.name === "SoundWaveAssetPtr")?.value;
        const cueNodes = cm.exports.map((_, i) => exportClass(cm, i));
        if (wp?.kind === "softObject") {
          const wm = g.loadPackage(packageOf(wp.assetPath));
          shapes.SoundWave = { sample: packageOf(wp.assetPath), fields: fields(props(wm)) };
          const wpProps = props(wm);
          const nc = wpProps.find((p) => p.name === "NumChannels")?.value;
          const sr = wpProps.find((p) => p.name === "SampleRate")?.value;
          const tail = "tail" in wm.exports[0]!.data ? wm.exports[0]!.data.tail : Buffer.alloc(0);
          audio = { format: wm.names.find((n) => /^OGG/.test(n)) ?? "?", numChannels: nc?.kind === "int" ? nc.value : undefined, sampleRate: sr?.kind === "int" ? sr.value : undefined, inlineOgg: tail.indexOf(Buffer.from("OggS")) >= 0, cueNodes };
        }
      }
    }
  }
  return {
    summary: {
      catalogs: catalogs.length,
      tracksInBaseCatalog: baseCatalogEntries.length,
      trackAssets: uassets.filter((p) => /\/DA_Track_[^/]*\.uasset$/.test(p)).length,
      maps: uassets.filter((p) => /\/Map_[^/]*\.uasset$/.test(p)).length,
      scores: uassets.filter((p) => /\/Score_[^/]*\.uasset$/.test(p)).length,
      soundWaves: uassets.filter((p) => /\/ScoreSoundAsset\//.test(p)).length,
      soundCues: uassets.filter((p) => /_Cue[^/]*\.uasset$/.test(p)).length,
    },
    catalogs,
    baseCatalog: BASE_CATALOG,
    baseCatalogEntries,
    shapes,
    scoreStats,
    audio,
  };
}
