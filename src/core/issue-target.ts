import { sortCues, sortDynamics, sortSides } from "./beatmap-io";
import type { EventRef } from "./preview-model";
import { sortNotes, type ProjectFile } from "./project";

/**
 * The event a validation issue is about, from its path (for example `easy.beatmap.json/notes/12`); undefined for
 * issues about the song as a whole. The numbers count in the exported order, which is sorted by time.
 */
export function issueTarget(p: ProjectFile, path: string): { diffIndex: number; ref: EventRef } | undefined {
  const m = /^(.+)\.beatmap\.json\/(notes|dynamics|cues|sides)\/(\d+)(?:\/|$)/.exec(path);
  if (!m) return undefined;
  const diffIndex = p.difficulties.findIndex((d) => d.id === m[1]), d = p.difficulties[diffIndex], i = Number(m[3]);
  if (!d) return undefined;
  const ref = ((): EventRef | undefined => {
    switch (m[2]) {
      case "notes": { const n = sortNotes(d.notes)[i]; return n && { kind: "note", t: n.t, lane: n.lane }; }
      case "dynamics": { const x = sortDynamics(d.dynamics ?? [])[i]; return x && { kind: "line", t: x.t, what: x.kind }; }
      case "cues": { const c = sortCues(d.cues ?? [])[i]; return c && { kind: "circle", t: c.t }; }
      default: { const s = sortSides(d.sides ?? [])[i]; return s && { kind: "side", t: s.t }; }
    }
  })();
  return ref && { diffIndex, ref };
}
