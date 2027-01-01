import { CUE_NAMES, type CueInstrument } from "./types";

/**
 * Who performs a custom song on Maestro's stage. The player picks this per song in the app; it is not part of
 * a song package. Every choice uses performers the installed base game already has.
 */
export const GROUPS = ["strings", "woodwinds", "brass", "percussion", "choirLeft", "choirCenter", "choirRight"] as const;
export type PerformerGroup = (typeof GROUPS)[number];
export const GROUP_NAMES: Record<PerformerGroup, string> = {
  strings: "Strings", woodwinds: "Woodwinds", brass: "Brass", percussion: "Percussion",
  choirLeft: "Choir, left", choirCenter: "Choir, centre", choirRight: "Choir, right",
};

export const PRESETS = {
  orchestra: { name: "Symphony orchestra", hint: "The default: strings, woodwinds, brass and percussion" },
  orchestraChoir: { name: "Orchestra and choir", hint: "The full orchestra with the whole choir behind it" },
  choir: { name: "Choir only", hint: "The whole choir, without an orchestra" },
  smallChoir: { name: "Small choir (schola)", hint: "Only the centre group of the choir" },
  strings: { name: "Baroque strings", hint: "A small string group with a solo violin and a harpsichord" },
  soloViolin: { name: "Solo violin", hint: "One violinist alone on the stage" },
  soloPiano: { name: "Solo piano", hint: "One pianist alone on the stage" },
  jazz: { name: "Jazz band", hint: "Piano, double bass, drums, saxophones, trumpets and trombones" },
} as const;
export type PresetId = keyof typeof PRESETS;
/** A preset, or "custom:" and at least one group, e.g. "custom:strings+choirCenter". */
export type EnsembleId = PresetId | `custom:${string}`;
export const DEFAULT_ENSEMBLE: EnsembleId = "orchestra";

export const customEnsemble = (groups: Iterable<PerformerGroup>): EnsembleId => {
  const set = new Set(groups);
  return `custom:${GROUPS.filter((g) => set.has(g)).join("+")}`;
};

/** The choice in its canonical form, or null when it is not one. */
export function parseEnsemble(v: unknown): EnsembleId | null {
  if (typeof v !== "string") return null;
  if (Object.hasOwn(PRESETS, v)) return v as PresetId;
  if (!v.startsWith("custom:")) return null;
  const parts = v.slice(7).split("+");
  if (parts.some((p) => !GROUPS.includes(p as PerformerGroup))) return null;
  return customEnsemble(parts as PerformerGroup[]);
}

export type Player =
  | "violin1" | "violin2" | "viola" | "cello" | "doubleBass" | "flute" | "oboe" | "clarinet" | "bassoon"
  | "horn" | "trumpet" | "trombone" | "tuba" | "timpani" | "cymbals" | "bassDrum" | "piano"
  | "violinSolo" | "harpsichord" | "saxophone" | "drums" | "choirLeft" | "choirCenter" | "choirRight";

const IN_GROUP: Record<PerformerGroup, Player[]> = {
  strings: ["violin1", "violin2", "viola", "cello", "doubleBass"],
  woodwinds: ["flute", "oboe", "clarinet", "bassoon"],
  brass: ["horn", "trumpet", "trombone", "tuba"],
  percussion: ["timpani", "cymbals", "bassDrum"],
  choirLeft: ["choirLeft"], choirCenter: ["choirCenter"], choirRight: ["choirRight"],
};
const CHOIR: Player[] = ["choirLeft", "choirCenter", "choirRight"];
const ORCHESTRA: Player[] = [...IN_GROUP.strings, ...IN_GROUP.woodwinds, "horn", "trumpet", "trombone", "timpani", "cymbals"];

/** Everyone on the stage for a choice. */
export function playersOf(id: EnsembleId): Player[] {
  switch (id) {
    case "orchestra": return ORCHESTRA;
    case "orchestraChoir": return [...GROUPS.flatMap((g) => IN_GROUP[g]), "piano"];
    case "choir": return CHOIR;
    case "smallChoir": return ["choirCenter"];
    case "strings": return ["violin1", "violin2", "violinSolo", "viola", "cello", "doubleBass", "harpsichord"];
    case "soloViolin": return ["violinSolo"];
    case "soloPiano": return ["piano"];
    case "jazz": return ["piano", "doubleBass", "drums", "saxophone", "trumpet", "trombone"];
    default: return GROUPS.filter((g) => id.slice(7).split("+").includes(g)).flatMap((g) => IN_GROUP[g]);
  }
}

/** Where a circle points: one kind of player, or a family of them. */
export type CueTarget = Player | "tutti" | "strings" | "violins" | "woodwinds" | "brass" | "choir";
const FAMILY: Partial<Record<CueTarget, Player[]>> = {
  strings: IN_GROUP.strings, violins: ["violin1", "violin2"], woodwinds: IN_GROUP.woodwinds, brass: IN_GROUP.brass, choir: CHOIR,
};
/** Who takes over a circle when its own players are not on the stage, best first. */
const STAND_INS: Record<Exclude<CueInstrument, "tutti">, CueTarget[]> = {
  strings: ["strings", "violinSolo", "choir", "piano"], violins: ["violins", "violinSolo", "choirLeft", "saxophone"],
  violin1: ["violin1", "violinSolo", "choirLeft", "saxophone"], violin2: ["violin2", "violinSolo", "choirLeft", "trumpet"],
  viola: ["viola", "choirCenter", "saxophone"], cello: ["cello", "choirRight", "doubleBass"], doubleBass: ["doubleBass", "choirRight", "tuba"],
  woodwinds: ["woodwinds", "saxophone", "choirCenter", "violin2"], flute: ["flute", "violin1", "choirCenter", "saxophone"], oboe: ["oboe", "violin2", "choirCenter", "saxophone"],
  clarinet: ["clarinet", "saxophone", "viola", "choirCenter"], bassoon: ["bassoon", "cello", "choirRight", "trombone"],
  brass: ["brass", "cello", "choirRight"], horn: ["horn", "trombone", "viola", "choirLeft"], trumpet: ["trumpet", "violin1", "choirCenter"], trombone: ["trombone", "cello", "choirRight"],
  timpani: ["timpani", "drums", "doubleBass", "choirRight"], cymbals: ["cymbals", "drums", "harpsichord", "choirLeft"],
};

/** The performers a circle points at with this ensemble; always someone who is on the stage. */
export function cueTarget(id: EnsembleId, cue: CueInstrument): CueTarget {
  const on = new Set(playersOf(id));
  // a family counts when at least two of its kinds are there; the choir only as a whole
  const present = (t: CueTarget) => {
    const members = FAMILY[t];
    if (!members) return on.has(t as Player);
    const n = members.filter((p) => on.has(p)).length;
    return t === "choir" ? n === members.length : n >= 2;
  };
  const onlyChoir = [...on].every((p) => CHOIR.includes(p));
  const single = on.size === 1 ? [...on][0]! : undefined;
  if (single) return single;
  if (cue === "tutti") return onlyChoir ? (present("choir") ? "choir" : [...on][0]!) : "tutti";
  return STAND_INS[cue].find(present) ?? (onlyChoir ? [...on][0]! : "tutti");
}

/** The players a target means, for drawing. */
export const playersAt = (id: EnsembleId, t: CueTarget): Player[] => {
  const on = playersOf(id);
  return t === "tutti" ? on : (FAMILY[t] ?? [t as Player]).filter((p) => on.includes(p));
};

const PLAYER_NAMES: Partial<Record<CueTarget, string>> = {
  tuba: "tuba", bassDrum: "bass drum", piano: "piano", violinSolo: "solo violin", harpsichord: "harpsichord", saxophone: "saxophones",
  drums: "drums", choir: "the choir", choirLeft: "choir, left", choirCenter: "choir, centre", choirRight: "choir, right", tutti: "everyone",
};
/** Who a circle points at, in words. */
export const targetName = (t: CueTarget): string => PLAYER_NAMES[t] ?? CUE_NAMES[t as CueInstrument];

export const ensembleName = (id: EnsembleId): string =>
  Object.hasOwn(PRESETS, id) ? PRESETS[id as PresetId].name : id.slice(7).split("+").map((g) => GROUP_NAMES[g as PerformerGroup]).join(", ");
