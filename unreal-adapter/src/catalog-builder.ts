/**
 * Local overlay of the base catalog /Game/LEVEL/Teatro/DA_Tracks: every original entry is kept in its
 * order and our tracks are appended. The overlay is produced on the user's machine from their own
 * install and is never distributed.
 */
import { BASE_CATALOG } from "./catalog-probe";
import { GameAssets, toPakPath } from "./game-assets";
import { serializePackage } from "./pak/package";
import type { PropValue } from "./pak/properties";

export class CatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogError";
  }
}

export interface CatalogOverlay {
  files: Map<string, Buffer>;
  originalEntries: string[];
  addedEntries: string[];
}

export function buildCatalogOverlay(g: GameAssets, trackObjectPaths: string[]): CatalogOverlay {
  const m = g.loadPackage(BASE_CATALOG);
  const d = m.exports[0]!.data;
  if (!("properties" in d)) throw new CatalogError("DA_Tracks has no tagged properties");
  const list = d.properties.find((p) => p.name === "TrackAssets");
  if (!list || list.value.kind !== "array" || list.value.innerType !== "SoftObjectProperty") throw new CatalogError("DA_Tracks.TrackAssets is not a soft object array in this build");
  const originalEntries = list.value.items.map((i) => (i.kind === "softObject" ? i.assetPath : ""));
  const lower = new Set(originalEntries.map((e) => e.toLowerCase()));
  const added: string[] = [];
  for (const t of trackObjectPaths) {
    if (lower.has(t.toLowerCase())) throw new CatalogError(`catalog already contains ${t}`);
    lower.add(t.toLowerCase());
    added.push(t);
  }
  const items: PropValue[] = [...list.value.items, ...added.map((assetPath) => ({ kind: "softObject" as const, assetPath, subPath: "" }))];
  list.value = { ...list.value, items };
  const out = serializePackage(m);
  return {
    files: new Map([[toPakPath(BASE_CATALOG, ".uasset"), out.uasset], [toPakPath(BASE_CATALOG, ".uexp"), out.uexp]]),
    originalEntries,
    addedEntries: added,
  };
}
